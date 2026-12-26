//! A microphone, held open for one dictation and no longer.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::mpsc::{channel, Receiver, RecvTimeoutError, Sender};
use std::sync::Arc;
use std::thread::JoinHandle;
use std::time::{Duration, Instant};

use cpal::traits::{DeviceTrait as _, HostTrait as _, StreamTrait as _};
use cpal::{ErrorKind, FromSample, SampleFormat, SizedSample};
use parking_lot::Mutex;
use tracing::warn;

use super::pcm;
use crate::error::{AppError, AppResult};
use crate::models::Microphone;

/// A recording stops itself here: a microphone somebody forgot is closed.
const LONGEST: Duration = Duration::from_secs(5 * 60);
const TICK: Duration = Duration::from_millis(80);

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Heard {
	/// How loud it is now, from 0 to 1.
	Level(f32),
	/// The microphone closed by itself: the time was up, or it was unplugged.
	/// What was recorded until then is kept.
	Ended,
}

pub struct Recording {
	samples: Arc<Mutex<Vec<f32>>>,
	rate: u32,
	/// Dropping it ends the thread, and the thread owns the stream.
	stop: Sender<()>,
	thread: JoinHandle<()>,
}

impl Recording {
	/// Blocks until the microphone is live, so "listening" is true once shown.
	/// `microphone` is a [`Microphone`]'s id, or none for the system's default.
	pub fn start(
		microphone: Option<String>,
		notify: impl Fn(Heard) + Send + 'static,
	) -> AppResult<Self> {
		let samples = Arc::new(Mutex::new(Vec::new()));
		let (stop, stopped) = channel();
		let (ready, opened) = channel();
		let into = samples.clone();
		let thread = std::thread::Builder::new().name("dictation".into()).spawn(move || {
			let lost = Arc::new(AtomicBool::new(false));
			match open(microphone.as_deref(), into.clone(), lost.clone()) {
				// The stream stays on the thread that opened it, which some
				// platforms ask for, and closes with it.
				Ok((_stream, rate)) => {
					let _ = ready.send(Ok(rate));
					listen(&into, rate, &lost, &stopped, notify);
				}
				Err(e) => drop(ready.send(Err(e))),
			}
		})?;
		let rate = opened.recv().map_err(|_| no_microphone())??;
		Ok(Self { samples, rate, stop, thread })
	}

	/// Close the microphone and take what it heard, at [`pcm::RATE`].
	pub fn finish(self) -> Vec<f32> {
		drop(self.stop);
		let _ = self.thread.join();
		let samples = std::mem::take(&mut *self.samples.lock());
		pcm::resample(&samples, self.rate)
	}
}

fn listen(
	samples: &Mutex<Vec<f32>>,
	rate: u32,
	lost: &AtomicBool,
	stopped: &Receiver<()>,
	notify: impl Fn(Heard),
) {
	let longest = LONGEST.as_secs() as usize * rate as usize;
	let opened = Instant::now();
	let mut seen = 0;
	while stopped.recv_timeout(TICK) == Err(RecvTimeoutError::Timeout) {
		let level = {
			let samples = samples.lock();
			let level = pcm::level(&samples[seen..]);
			seen = samples.len();
			level
		};
		notify(Heard::Level(level));
		// By the clock too, for a device that is open and delivers nothing.
		if seen >= longest || opened.elapsed() >= LONGEST || lost.load(Ordering::Relaxed) {
			notify(Heard::Ended);
			return;
		}
	}
}

fn find(id: &str) -> Option<cpal::Device> {
	cpal::default_host().device_by_id(&id.parse().ok()?)
}

/// The microphones there are now. Listing them opens none, and asks nobody.
pub fn microphones() -> AppResult<Vec<Microphone>> {
	let devices = cpal::default_host()
		.input_devices()
		.map_err(|e| AppError::Process(format!("The microphones could not be listed: {e}")))?;
	let mut found: Vec<Microphone> = Vec::new();
	for device in devices {
		let (Ok(id), Ok(about)) = (device.id(), device.description()) else { continue };
		let name = about.name().to_owned();
		// ALSA has several entries for one device.
		if found.iter().all(|m| m.name != name) {
			found.push(Microphone { id: id.to_string(), name });
		}
	}
	Ok(found)
}

fn no_microphone() -> AppError {
	AppError::Process("No microphone was found.".into())
}

type Samples = Arc<Mutex<Vec<f32>>>;

/// What keeps the samples coming for as long as it is held.
type Source = Box<dyn std::any::Any>;

fn open(
	microphone: Option<&str>,
	samples: Samples,
	lost: Arc<AtomicBool>,
) -> AppResult<(Source, u32)> {
	#[cfg(debug_assertions)]
	if let Some(recording) = stand_in(&samples)? {
		return Ok((recording, pcm::RATE));
	}
	let failed = |e: cpal::Error| {
		warn!(error = %e, "could not open the microphone");
		AppError::Process(match e.kind() {
			ErrorKind::PermissionDenied => DENIED.into(),
			ErrorKind::DeviceBusy => "Another application is using the microphone.".into(),
			_ => format!("The microphone could not be opened: {e}"),
		})
	};
	// One that is not plugged in today gives way to the default.
	let device = microphone
		.and_then(find)
		.or_else(|| cpal::default_host().default_input_device())
		.ok_or_else(no_microphone)?;
	let config = device.default_input_config().map_err(failed)?;
	let rate = config.sample_rate();
	let stream = match config.sample_format() {
		SampleFormat::F32 => stream::<f32>(&device, config.into(), samples, lost),
		SampleFormat::I16 => stream::<i16>(&device, config.into(), samples, lost),
		SampleFormat::I32 => stream::<i32>(&device, config.into(), samples, lost),
		SampleFormat::U8 => stream::<u8>(&device, config.into(), samples, lost),
		other => {
			return Err(AppError::Process(format!(
				"The microphone's {other} format is not supported."
			)))
		}
	}
	.map_err(failed)?;
	stream.play().map_err(failed)?;
	Ok((Box::new(stream), rate))
}

fn stream<T: SizedSample>(
	device: &cpal::Device,
	config: cpal::StreamConfig,
	samples: Samples,
	lost: Arc<AtomicBool>,
) -> Result<cpal::Stream, cpal::Error>
where
	f32: FromSample<T>,
{
	let channels = usize::from(config.channels.max(1));
	device.build_input_stream(
		config,
		move |data: &[T], _: &_| {
			let mono = data.chunks_exact(channels).map(|frame| {
				frame.iter().map(|s| f32::from_sample_(*s)).sum::<f32>() / channels as f32
			});
			samples.lock().extend(mono);
		},
		move |e| {
			warn!(error = %e, "microphone");
			// The others are a stream that goes on.
			if !matches!(
				e.kind(),
				ErrorKind::DeviceChanged | ErrorKind::Xrun | ErrorKind::RealtimeDenied
			) {
				lost.store(true, Ordering::Relaxed);
			}
		},
		None,
	)
}

/// A file of 16 kHz mono `f32` heard at the speed of speech, to exercise the
/// whole path without a voice or a permission dialog.
#[cfg(debug_assertions)]
fn stand_in(samples: &Samples) -> AppResult<Option<Source>> {
	let Some(path) = std::env::var_os("FACTORAI_DICTATION_PCM") else { return Ok(None) };
	let bytes = std::fs::read(path)?;
	let samples = Arc::downgrade(samples);
	std::thread::spawn(move || {
		let speech: Vec<_> =
			bytes.as_chunks::<4>().0.iter().copied().map(f32::from_le_bytes).collect();
		for chunk in speech.chunks(pcm::RATE as usize / 50) {
			let Some(samples) = samples.upgrade() else { return };
			samples.lock().extend(chunk);
			drop(samples);
			std::thread::sleep(Duration::from_millis(20));
		}
	});
	Ok(Some(Box::new(())))
}

#[cfg(target_os = "macos")]
const DENIED: &str = "factorai may not use the microphone. Allow it in System Settings, \
	under Privacy & Security, Microphone.";
#[cfg(windows)]
const DENIED: &str = "factorai may not use the microphone. Allow desktop apps in Settings, \
	under Privacy & security, Microphone.";
#[cfg(not(any(target_os = "macos", windows)))]
const DENIED: &str = "factorai may not use the microphone. Check your audio permissions.";

/// Ask macOS for the microphone, waiting for the human the first time. Without
/// this a refused microphone opens, and records silence.
#[cfg(target_os = "macos")]
pub fn ask() -> AppResult<()> {
	use block2::RcBlock;
	use objc2::runtime::Bool;
	use objc2_av_foundation::{AVAuthorizationStatus, AVCaptureDevice, AVMediaTypeAudio};

	#[cfg(debug_assertions)]
	if std::env::var_os("FACTORAI_DICTATION_PCM").is_some() {
		return Ok(());
	}
	// SAFETY: a constant the framework exports.
	let audio = unsafe { AVMediaTypeAudio }.ok_or_else(no_microphone)?;
	// SAFETY: a class method, with one of the two media types it accepts.
	let granted = match unsafe { AVCaptureDevice::authorizationStatusForMediaType(audio) } {
		AVAuthorizationStatus::Authorized => true,
		AVAuthorizationStatus::NotDetermined => {
			let (answer, answered) = channel();
			let handler = RcBlock::new(move |yes: Bool| {
				let _ = answer.send(yes.as_bool());
			});
			// SAFETY: the framework copies the block and calls it once, on a queue of
			// its own. `Info.plist` has the usage text without which it would abort.
			unsafe {
				AVCaptureDevice::requestAccessForMediaType_completionHandler(audio, &handler);
			}
			answered.recv().unwrap_or(false)
		}
		_ => false,
	};
	if granted {
		Ok(())
	} else {
		Err(AppError::Process(DENIED.into()))
	}
}

/// Elsewhere, opening the microphone is what asks.
#[cfg(not(target_os = "macos"))]
pub fn ask() -> AppResult<()> {
	Ok(())
}

#[cfg(test)]
mod tests {
	use super::*;

	/// What `listen` says while a recording of `samples` runs, until it returns.
	fn heard(samples: Vec<f32>, rate: u32, lost: bool) -> Vec<Heard> {
		let said = Mutex::new(Vec::new());
		let (stop, stopped) = channel();
		std::thread::scope(|scope| {
			let said = &said;
			scope.spawn(move || {
				let samples = Mutex::new(samples);
				listen(&samples, rate, &AtomicBool::new(lost), &stopped, |h| said.lock().push(h));
			});
			std::thread::sleep(TICK * 4);
			drop(stop);
		});
		said.into_inner()
	}

	#[test]
	fn a_recording_reports_its_level_until_it_is_stopped() {
		let heard = heard(vec![0.9; 100], pcm::RATE, false);
		assert_eq!(heard[0], Heard::Level(1.0));
		assert!(heard.len() > 1 && heard[1..].iter().all(|h| *h == Heard::Level(0.0)));
	}

	#[test]
	fn a_microphone_that_is_lost_or_forgotten_closes_itself() {
		assert_eq!(heard(Vec::new(), pcm::RATE, true), [Heard::Level(0.0), Heard::Ended]);
		let forgotten = vec![0.0; LONGEST.as_secs() as usize * 10];
		assert_eq!(heard(forgotten, 10, false), [Heard::Level(0.0), Heard::Ended]);
	}
	/// On a machine without a microphone there is nothing to list.
	#[test]
	fn a_listed_microphone_is_found_by_its_id_and_an_unknown_one_is_not() {
		for microphone in microphones().unwrap_or_default() {
			assert!(find(&microphone.id).is_some(), "{microphone:?}");
		}
		assert!(find("").is_none());
		assert!(find("unknown:microphone").is_none());
	}
}
