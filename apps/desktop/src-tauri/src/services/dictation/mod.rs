//! Dictation (F35, ADR-0105): a microphone, a speech model on this computer
//! and the text it hears. Nothing recorded is written to disk or sent anywhere.
//!
//! It belongs to the window and not to a host: with a WSL backend the
//! microphone is still the one on the Windows side (ADR-0098).

mod microphone;
mod pcm;
mod speech_model;
mod transcriber;

use std::path::PathBuf;
use std::sync::Arc;

use parking_lot::Mutex;
use tokio::sync::Notify;

pub use microphone::{microphones, Heard};
pub use transcriber::ran_as_child;

use crate::commands::off_main;
use crate::error::{AppError, AppResult};
use crate::models::{DictationOptions, DictationStatus, SpeechModelId};
use microphone::Recording;
use speech_model::{SpeechModel, PARAKEET, WHISPER};
use transcriber::Transcriber;

/// The one dictation there can be. `work` is there while the microphone is: not
/// yet while it opens, and no longer while the text is made.
struct Active {
	id: String,
	model: SpeechModelId,
	cancel: Arc<Notify>,
	work: Option<(Recording, Transcriber)>,
}

pub struct Dictation {
	/// The recommended one first.
	models: [SpeechModel; 2],
	active: Mutex<Option<Active>>,
}

impl Dictation {
	pub fn new(data_dir: PathBuf) -> Self {
		Self {
			models: [PARAKEET, WHISPER].map(|m| SpeechModel::new(data_dir.join("models"), m)),
			active: Mutex::new(None),
		}
	}

	pub fn status(&self) -> DictationStatus {
		let models = self.models.iter().map(SpeechModel::status).collect();
		DictationStatus { models, unsupported: unsupported() }
	}

	pub fn model(&self, id: SpeechModelId) -> AppResult<&SpeechModel> {
		self.models
			.iter()
			.find(|m| m.id() == id)
			.ok_or_else(|| AppError::NotFound("No such speech model.".into()))
	}

	/// Delete a model, and end the dictation that is using it.
	pub fn delete(&self, id: SpeechModelId) -> AppResult<()> {
		if self.active.lock().as_ref().is_some_and(|a| a.model == id) {
			self.cancel(None);
		}
		self.model(id)?.delete()
	}

	/// Open the microphone. `id` is the renderer's name for this dictation, so
	/// that a late stop or cancel cannot reach the next one.
	pub async fn start(
		&self,
		id: String,
		options: DictationOptions,
		notify: impl Fn(Heard) + Send + 'static,
	) -> AppResult<()> {
		self.cancel(None);
		if let Some(reason) = unsupported() {
			return Err(AppError::Process(reason));
		}
		let model = self
			.model(options.model)?
			.ready()
			.ok_or_else(|| AppError::NotFound("Download the speech model first.".into()))?;
		let opening =
			Active { id: id.clone(), model: options.model, cancel: Arc::default(), work: None };
		*self.active.lock() = Some(opening);
		let work = async {
			off_main(microphone::ask).await?;
			let transcriber = Transcriber::spawn(&model, options.language.as_deref())?;
			let recording = off_main(move || Recording::start(options.microphone, notify)).await?;
			Ok((recording, transcriber))
		};
		let opened = work.await;
		let mut active = self.active.lock();
		// Cancelled meanwhile, perhaps for another: then this microphone closes here.
		let Some(this) = active.as_mut().filter(|a| a.id == id) else { return Ok(()) };
		match opened {
			Ok(work) => this.work = Some(work),
			Err(e) => {
				*active = None;
				return Err(e);
			}
		}
		Ok(())
	}

	/// Close the microphone and answer with what was said. Empty when that was
	/// nothing, or when it was cancelled meanwhile.
	pub async fn stop(&self, id: &str) -> AppResult<String> {
		let taken = self
			.active
			.lock()
			.as_mut()
			.filter(|a| a.id == id)
			.and_then(|a| Some((a.work.take()?, a.cancel.clone())));
		let Some(((recording, transcriber), cancel)) = taken else { return Ok(String::new()) };
		let work = async {
			let samples = off_main(move || Ok(recording.finish())).await?;
			transcriber.run(&samples).await
		};
		let said = tokio::select! {
			said = work => said,
			() = cancel.notified() => Ok(String::new()),
		};
		self.active.lock().take_if(|a| a.id == id);
		said
	}

	/// Throw a dictation away: this one, or whichever there is. Dropping it
	/// closes the microphone and kills the child.
	pub fn cancel(&self, id: Option<&str>) {
		let gone = self.active.lock().take_if(|a| id.is_none_or(|id| a.id == id));
		if let Some(active) = gone {
			active.cancel.notify_one();
		}
	}
}

/// Why this computer cannot run the model, if it cannot. The engine is built
/// for processors with AVX2 (`.cargo/config.toml`), and would crash on others.
fn unsupported() -> Option<String> {
	#[cfg(all(target_arch = "x86_64", not(target_os = "macos")))]
	if !(is_x86_feature_detected!("avx2")
		&& is_x86_feature_detected!("fma")
		&& is_x86_feature_detected!("f16c")
		&& is_x86_feature_detected!("bmi2"))
	{
		return Some("Dictation needs a processor with AVX2.".into());
	}
	None
}

#[cfg(test)]
mod tests {
	use super::*;

	fn options() -> DictationOptions {
		DictationOptions { model: SpeechModelId::Whisper, language: None, microphone: None }
	}

	#[tokio::test]
	async fn without_a_model_nothing_opens_the_microphone() {
		let tmp = tempfile::tempdir().expect("tempdir");
		let dictation = Dictation::new(tmp.path().into());
		assert!(dictation.start("a".into(), options(), |_| ()).await.is_err());
		assert!(dictation.active.lock().is_none());
		assert_eq!(dictation.stop("a").await.expect("nothing to stop"), "");
	}

	#[tokio::test]
	async fn a_late_cancel_does_not_reach_the_next_dictation() {
		let dictation = Dictation::new(PathBuf::new());
		let model = SpeechModelId::Whisper;
		let next = Active { id: "next".into(), model, cancel: Arc::default(), work: None };
		*dictation.active.lock() = Some(next);
		dictation.cancel(Some("previous"));
		assert!(dictation.active.lock().is_some());
		dictation.cancel(None);
		assert!(dictation.active.lock().is_none());
	}
	#[test]
	fn deleting_a_model_ends_only_the_dictation_that_uses_it() {
		let tmp = tempfile::tempdir().expect("tempdir");
		let dictation = Dictation::new(tmp.path().into());
		let model = SpeechModelId::Whisper;
		let one = Active { id: "one".into(), model, cancel: Arc::default(), work: None };
		*dictation.active.lock() = Some(one);
		dictation.delete(SpeechModelId::Parakeet).expect("delete");
		assert!(dictation.active.lock().is_some());
		dictation.delete(model).expect("delete");
		assert!(dictation.active.lock().is_none());
	}
}
