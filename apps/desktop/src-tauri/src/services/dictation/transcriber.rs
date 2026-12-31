//! Speech to text in a child process: this binary again, with [`FLAG`].
//!
//! The recogniser is native code that ends the process on a failed assertion.
//! Ours holds every live agent, so it does not run there (ADR-0105).

use std::io::{Read, Write};
use std::path::Path;
use std::process::Stdio;
use std::time::Duration;

use anyhow::{ensure, Context};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncBufReadExt as _, AsyncRead, AsyncWriteExt as _, BufReader};
use tokio::process::{Child, Command};
use tokio::time::timeout;
use transcribe_cpp::{Model, RunOptions};

use super::pcm;
use crate::error::{AppError, AppResult};

const FLAG: &str = "--transcribe";

/// How long an answer may take to arrive from a child that has ended.
const LAST_WORDS: Duration = Duration::from_secs(1);

/// What the child prints, once.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
enum Answer {
	Text(String),
	Error(String),
}

impl Answer {
	/// As it goes through the pipe: the new line is what tells the reader it is whole.
	fn line(&self) -> serde_json::Result<Vec<u8>> {
		let mut line = serde_json::to_vec(self)?;
		line.push(b'\n');
		Ok(line)
	}
}

/// A child that is loading the model, or has it. Dropping it kills it.
pub struct Transcriber(Child);

impl Transcriber {
	/// Started with the recording, so the model loads while the human speaks.
	/// `language` is a hint for the models that take one.
	pub fn spawn(model: &Path, language: Option<&str>) -> AppResult<Self> {
		let mut command = Command::new(std::env::current_exe()?);
		command
			.arg(FLAG)
			.arg(model)
			.args(language)
			.stdin(Stdio::piped())
			.stdout(Stdio::piped())
			.stderr(Stdio::null())
			.kill_on_drop(true);
		#[cfg(windows)]
		command.creation_flags(windows_sys::Win32::System::Threading::CREATE_NO_WINDOW);
		Ok(Self(command.spawn()?))
	}

	/// What was said in `samples`, at [`pcm::RATE`]. Empty when nothing was.
	pub async fn run(self, samples: &[f32]) -> AppResult<String> {
		let Self(mut child) = self;
		let stopped = || AppError::Process("The speech engine stopped. Try again.".into());
		let mut input = (samples.len() as u32).to_le_bytes().to_vec();
		input.extend(samples.iter().flat_map(|s| s.to_le_bytes()));
		let (stdin, stdout) = (child.stdin.take(), child.stdout.take());
		let exchange = async {
			if let Some(mut stdin) = stdin {
				stdin.write_all(&input).await?;
			}
			match stdout {
				Some(stdout) => answer_line(stdout).await,
				None => Ok(Vec::new()),
			}
		};
		tokio::pin!(exchange);
		let output = tokio::select! {
			output = &mut exchange => output,
			// What it wrote before it ended is in the pipe already. A crash wrote
			// nothing, and the end of the pipe may be another program's to give.
			_ = child.wait() => timeout(LAST_WORDS, exchange).await.unwrap_or(Ok(Vec::new())),
		};
		let output = output.map_err(|_| stopped())?;
		let _ = child.wait().await;
		match serde_json::from_slice(&output) {
			Ok(Answer::Text(text)) => Ok(text),
			Ok(Answer::Error(reason)) => Err(AppError::Process(reason)),
			Err(_) => Err(stopped()),
		}
	}
}

/// The answer is one line, and not all until the pipe ends: another program can hold
/// it open after the child is gone (03-backend § "What a child prints"). What was said
/// does not go to a file, as other output does.
async fn answer_line(stdout: impl AsyncRead + Unpin) -> std::io::Result<Vec<u8>> {
	let mut line = Vec::new();
	BufReader::new(stdout).read_until(b'\n', &mut line).await?;
	Ok(line)
}

/// The child's side. True when this process was started as one, and is done.
pub fn ran_as_child() -> bool {
	let mut args = std::env::args_os().skip(1);
	if args.next().is_none_or(|a| a != FLAG) {
		return false;
	}
	let Some(model) = args.next() else { return true };
	let language = args.next().and_then(|l| l.into_string().ok());
	let answer = match transcribe(Path::new(&model), language, std::io::stdin().lock()) {
		Ok(text) => Answer::Text(text),
		Err(e) => Answer::Error(format!("{e:#}")),
	};
	if let Ok(line) = answer.line() {
		let _ = std::io::stdout().write_all(&line);
	}
	true
}

fn transcribe(
	model: &Path,
	language: Option<String>,
	mut input: impl Read,
) -> anyhow::Result<String> {
	transcribe_cpp::disable_logging();
	let model = Model::load(model).context("The speech model could not be opened")?;
	let whisper = model.arch() == "whisper";
	let mut session = model.session().context("The speech model could not start")?;
	let options = RunOptions { language: language.filter(|_| whisper), ..Default::default() };
	let samples = read_samples(&mut input)?;
	let mut said = Vec::new();
	// Under a tenth of a second there is no word, and too little to decode.
	let shortest = pcm::RATE as usize / 10;
	for piece in pcm::pieces(&samples).into_iter().filter(|p| p.len() >= shortest) {
		// Whisper answers silence with a "Thank you." nobody said, and is sure of
		// it. Parakeet answers with nothing, and hears better than this check.
		if whisper && !pcm::has_voice(piece) {
			continue;
		}
		let heard = session.run(piece, &options).context("Speech recognition failed")?;
		said.push(heard.text.trim().to_owned());
	}
	said.retain(|s| s.contains(char::is_alphanumeric));
	Ok(said.join(" "))
}

/// The length comes first, so a parent that died mid-write is an error here
/// and not half a message to work on.
fn read_samples(input: &mut impl Read) -> anyhow::Result<Vec<f32>> {
	let mut count = [0; 4];
	input.read_exact(&mut count).context("No recording arrived")?;
	let mut bytes = Vec::new();
	// Not to the end of the pipe, which another program can hold open.
	let length = u64::from(u32::from_le_bytes(count)) * 4;
	input.take(length).read_to_end(&mut bytes)?;
	ensure!(bytes.len() as u64 == length, "The recording is incomplete");
	Ok(bytes.as_chunks::<4>().0.iter().copied().map(f32::from_le_bytes).collect())
}

#[cfg(test)]
mod tests {
	use super::*;

	#[test]
	fn a_recording_survives_the_pipe_and_half_of_one_is_refused() {
		let mut wire = 2u32.to_le_bytes().to_vec();
		wire.extend([0.25f32, -1.0].iter().flat_map(|s| s.to_le_bytes()));
		assert_eq!(read_samples(&mut wire.as_slice()).expect("whole"), [0.25, -1.0]);
		assert!(read_samples(&mut &wire[..8]).is_err());
		assert!(read_samples(&mut [].as_slice()).is_err());
	}

	#[tokio::test]
	async fn an_answer_is_read_while_another_program_holds_the_pipe_open() {
		let (mut child, parent) = tokio::io::duplex(64);
		let answer = Answer::Text("two\nlines".into());
		child.write_all(&answer.line().expect("encode")).await.expect("write");
		let line = timeout(Duration::from_secs(5), answer_line(parent))
			.await
			.expect("it waits for the end of the pipe")
			.expect("read");
		let read = serde_json::from_slice(&line).expect("one whole answer");
		assert!(matches!(read, Answer::Text(text) if text == "two\nlines"));
	}

	/// Another program can hold the recording's pipe open too, so it has no end.
	#[test]
	fn a_recording_is_read_by_its_length_and_not_to_the_end_of_the_pipe() {
		struct Held;
		impl Read for Held {
			fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
				Err(std::io::Error::other("it would wait here"))
			}
		}
		let mut wire = 1u32.to_le_bytes().to_vec();
		wire.extend(0.5f32.to_le_bytes());
		assert_eq!(read_samples(&mut wire.as_slice().chain(Held)).expect("whole"), [0.5]);
	}

	#[cfg(unix)]
	#[tokio::test]
	async fn an_engine_that_crashes_is_an_error_while_another_program_holds_its_output() {
		let child = Command::new("/bin/sh")
			.args(["-c", "head -c 4 >/dev/null; sleep 6 & exit 134"])
			.stdin(Stdio::piped())
			.stdout(Stdio::piped())
			.kill_on_drop(true)
			.spawn()
			.expect("start");
		let started = std::time::Instant::now();
		assert!(Transcriber(child).run(&[]).await.is_err());
		assert!(started.elapsed() < Duration::from_secs(5), "waited for the other");
	}

	#[test]
	fn a_missing_model_is_a_reason_and_not_a_crash() {
		let error = transcribe(Path::new("/nowhere/model.gguf"), None, [].as_slice())
			.expect_err("no model");
		assert!(error.to_string().contains("could not be opened"), "{error}");
	}
}
