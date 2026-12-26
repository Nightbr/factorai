//! A speech model on disk (F35): one file, fetched when the human asks.

use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};

use parking_lot::Mutex;
use sha2::{Digest, Sha256};
use tokio::io::AsyncWriteExt as _;
use tokio::sync::Notify;
use tracing::warn;

use crate::error::{AppError, AppResult};
use crate::models::{SpeechModelId, SpeechModelState, SpeechModelStatus};

/// One published file. The revision is in the URL and the hash is checked, so
/// what runs is what was chosen here whatever the host serves later (ADR-0105).
pub struct Source {
	pub id: SpeechModelId,
	pub url: &'static str,
	pub file: &'static str,
	pub bytes: u64,
	pub sha256: &'static str,
}

/// NVIDIA Parakeet TDT 0.6B v3 (CC BY 4.0), quantized. 25 European languages,
/// told apart by the model itself.
pub const PARAKEET: Source = Source {
	id: SpeechModelId::Parakeet,
	url: "https://huggingface.co/handy-computer/parakeet-tdt-0.6b-v3-gguf/resolve/\
		d8d8c32cb2017c57e5307767343e97870f8a7f53/parakeet-tdt-0.6b-v3-Q4_K_M.gguf",
	file: "parakeet-tdt-0.6b-v3-Q4_K_M.gguf",
	bytes: 485_425_504,
	sha256: "b68557be1e3c40207fd7c4bd9d63f1d3316b963f15325bfb0cc16a8bb0ffd181",
};

/// OpenAI Whisper large-v3-turbo (MIT), quantized. About a hundred languages,
/// and much slower than Parakeet without a GPU. The smaller files of the same
/// model are slower still there, and make more mistakes in French.
pub const WHISPER: Source = Source {
	id: SpeechModelId::Whisper,
	url: "https://huggingface.co/handy-computer/whisper-large-v3-turbo-gguf/resolve/\
		18ada752005f5fddef499256f9a458d0b37a203a/whisper-large-v3-turbo-Q8_0.gguf",
	file: "whisper-large-v3-turbo-Q8_0.gguf",
	bytes: 886_381_728,
	sha256: "257aa7ec9121c22c167d5e2c49e3e76b4ba0e6e27ebc13074eba0a80f8190220",
};

const CONNECT_TIMEOUT: Duration = Duration::from_secs(10);
/// Between two reads, not for the whole file.
const READ_TIMEOUT: Duration = Duration::from_secs(30);
const REPORT_EVERY: Duration = Duration::from_millis(200);

struct Download {
	received: u64,
	cancel: Arc<Notify>,
}

pub struct SpeechModel {
	dir: PathBuf,
	source: Source,
	download: Mutex<Option<Download>>,
}

impl SpeechModel {
	pub fn new(dir: PathBuf, source: Source) -> Self {
		Self { dir, source, download: Mutex::new(None) }
	}

	fn path(&self) -> PathBuf {
		self.dir.join(self.source.file)
	}

	/// The file, once there is a whole one. It only gets its name after its
	/// hash was checked, so its size is enough here.
	pub fn ready(&self) -> Option<PathBuf> {
		let path = self.path();
		let whole = std::fs::metadata(&path).is_ok_and(|m| m.len() == self.source.bytes);
		whole.then_some(path)
	}

	pub fn id(&self) -> SpeechModelId {
		self.source.id
	}

	pub fn status(&self) -> SpeechModelStatus {
		let received = self.download.lock().as_ref().map(|d| d.received);
		let state = match received {
			Some(_) => SpeechModelState::Downloading,
			None if self.ready().is_some() => SpeechModelState::Ready,
			None => SpeechModelState::Missing,
		};
		SpeechModelStatus {
			id: self.source.id,
			state,
			received_bytes: received.unwrap_or(0),
			size_bytes: self.source.bytes,
		}
	}

	/// Fetch the model. Returns when it is there, or when it was cancelled.
	pub async fn download(&self, report: impl Fn()) -> AppResult<()> {
		if self.ready().is_some() {
			return Ok(());
		}
		let cancel = Arc::new(Notify::new());
		{
			let mut slot = self.download.lock();
			if slot.is_some() {
				return Ok(());
			}
			*slot = Some(Download { received: 0, cancel: cancel.clone() });
		}
		report();
		let part = self.path().with_extension("part");
		let outcome = tokio::select! {
			done = self.fetch(&part, &report) => done,
			() = cancel.notified() => Ok(()),
		};
		// Gone already when it was renamed. No resume: a partial file is not kept.
		let _ = tokio::fs::remove_file(&part).await;
		*self.download.lock() = None;
		report();
		outcome
	}

	pub fn cancel(&self) {
		if let Some(download) = self.download.lock().as_ref() {
			download.cancel.notify_one();
		}
	}

	pub fn delete(&self) -> AppResult<()> {
		match std::fs::remove_file(self.path()) {
			Err(e) if e.kind() != std::io::ErrorKind::NotFound => Err(e.into()),
			_ => Ok(()),
		}
	}

	async fn fetch(&self, part: &Path, report: &impl Fn()) -> AppResult<()> {
		let unreachable = |e: reqwest::Error| {
			warn!(error = %e, "speech model download failed");
			AppError::Process(
				"The speech model could not be downloaded. Check your connection.".into(),
			)
		};
		// The process's TLS provider, as `services::linear` installs it.
		if rustls::crypto::CryptoProvider::get_default().is_none() {
			let _ = rustls::crypto::ring::default_provider().install_default();
		}
		let client = reqwest::Client::builder()
			.user_agent(concat!("factorai/", env!("CARGO_PKG_VERSION")))
			.connect_timeout(CONNECT_TIMEOUT)
			.read_timeout(READ_TIMEOUT)
			.build()
			.map_err(unreachable)?;
		let mut response = client
			.get(self.source.url)
			.send()
			.await
			.and_then(reqwest::Response::error_for_status)
			.map_err(unreachable)?;

		tokio::fs::create_dir_all(&self.dir).await?;
		let mut file = tokio::fs::File::create(part).await?;
		let mut hash = Sha256::new();
		let mut received = 0;
		let mut reported = Instant::now();
		while let Some(chunk) = response.chunk().await.map_err(unreachable)? {
			received += chunk.len() as u64;
			if received > self.source.bytes {
				break;
			}
			hash.update(&chunk);
			file.write_all(&chunk).await?;
			if let Some(download) = self.download.lock().as_mut() {
				download.received = received;
			}
			if reported.elapsed() >= REPORT_EVERY {
				reported = Instant::now();
				report();
			}
		}
		file.sync_all().await?;
		drop(file);
		if received != self.source.bytes || format!("{:x}", hash.finalize()) != self.source.sha256 {
			return Err(AppError::Process(
				"The downloaded speech model is not the expected file, so it was deleted.".into(),
			));
		}
		tokio::fs::rename(part, self.path()).await?;
		Ok(())
	}
}

#[cfg(test)]
mod tests {
	use super::*;
	use std::io::{Read as _, Write as _};
	use std::sync::atomic::{AtomicU32, Ordering};

	const HELLO: &str = "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824";

	/// Answers one request, then holds the connection when `stall` is set.
	fn serve(body: &'static str, stall: bool) -> &'static str {
		let listener = std::net::TcpListener::bind("127.0.0.1:0").expect("bind");
		let url = format!("http://{}/model", listener.local_addr().expect("address"));
		std::thread::spawn(move || {
			let (mut socket, _) = listener.accept().expect("accept");
			let _ = socket.read(&mut [0; 2048]);
			let length = if stall { body.len() + 1 } else { body.len() };
			let _ = write!(socket, "HTTP/1.1 200 OK\r\nContent-Length: {length}\r\n\r\n{body}");
			if stall {
				let _ = socket.read(&mut [0; 1]);
			}
		});
		url.leak()
	}

	fn model(dir: &Path, url: &'static str, bytes: u64) -> SpeechModel {
		let id = SpeechModelId::Parakeet;
		let source = Source { id, url, file: "m.gguf", bytes, sha256: HELLO };
		SpeechModel::new(dir.join("models"), source)
	}

	fn files(dir: &Path) -> usize {
		std::fs::read_dir(dir.join("models")).map_or(0, Iterator::count)
	}

	#[tokio::test]
	async fn a_verified_file_is_ready_and_can_be_deleted() {
		let tmp = tempfile::tempdir().expect("tempdir");
		let model = model(tmp.path(), serve("hello", false), 5);
		assert_eq!(model.status().state, SpeechModelState::Missing);
		assert_eq!(model.status().size_bytes, 5);
		let reports = AtomicU32::new(0);
		let count = || {
			reports.fetch_add(1, Ordering::Relaxed);
		};
		model.download(count).await.expect("download");
		assert!(reports.load(Ordering::Relaxed) >= 2);
		assert_eq!(model.status().state, SpeechModelState::Ready);
		assert_eq!(files(tmp.path()), 1);
		model.delete().expect("delete");
		model.delete().expect("deleting nothing is fine");
		assert_eq!(model.status().state, SpeechModelState::Missing);
	}

	#[tokio::test]
	async fn a_file_that_is_not_the_pinned_one_is_not_kept() {
		for body in ["jello", "hell", "hello and more"] {
			let tmp = tempfile::tempdir().expect("tempdir");
			let model = model(tmp.path(), serve(body, false), 5);
			assert!(model.download(|| ()).await.is_err(), "{body}");
			assert_eq!(model.status().state, SpeechModelState::Missing);
			assert_eq!(files(tmp.path()), 0);
		}
	}

	#[tokio::test]
	async fn cancelling_leaves_nothing_behind() {
		let tmp = tempfile::tempdir().expect("tempdir");
		let model = model(tmp.path(), serve("hell", true), 5);
		let stop = async {
			while model.status().received_bytes == 0 {
				tokio::time::sleep(Duration::from_millis(5)).await;
			}
			assert_eq!(model.status().state, SpeechModelState::Downloading);
			model.cancel();
		};
		let (outcome, ()) = tokio::join!(model.download(|| ()), stop);
		outcome.expect("a cancel is not a failure");
		assert_eq!(model.status().state, SpeechModelState::Missing);
		assert_eq!(files(tmp.path()), 0);
	}
}
