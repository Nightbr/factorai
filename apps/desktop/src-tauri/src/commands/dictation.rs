//! Dictation (F35, ADR-0105). Desktop only, and answered by the window itself
//! even when its host is a WSL distribution.

use std::sync::Arc;

use serde_json::json;
use tauri::{AppHandle, Emitter as _, State};

use super::off_main;
use crate::error::AppResult;
use crate::models::{DictationOptions, DictationStatus, Microphone, SpeechModelId};
use crate::services::dictation::{microphones, Dictation, Heard};

type Service<'a> = State<'a, Arc<Dictation>>;

#[tauri::command]
pub fn dictation_status(dictation: Service<'_>) -> DictationStatus {
	dictation.status()
}

#[tauri::command]
pub async fn dictation_microphones() -> AppResult<Vec<Microphone>> {
	off_main(microphones).await
}

/// Returns once the model is there or the download was cancelled. Progress is
/// `dictation:model`, for the settings row and the composer alike.
#[tauri::command]
pub async fn dictation_download_model(
	app: AppHandle,
	dictation: Service<'_>,
	model: SpeechModelId,
) -> AppResult<()> {
	let service = dictation.inner().clone();
	dictation
		.model(model)?
		.download(move || {
			let _ = app.emit("dictation:model", service.status());
		})
		.await
}

#[tauri::command]
pub fn dictation_cancel_download(dictation: Service<'_>, model: SpeechModelId) -> AppResult<()> {
	dictation.model(model)?.cancel();
	Ok(())
}

#[tauri::command]
pub fn dictation_delete_model(
	app: AppHandle,
	dictation: Service<'_>,
	model: SpeechModelId,
) -> AppResult<()> {
	dictation.delete(model)?;
	let _ = app.emit("dictation:model", dictation.status());
	Ok(())
}

#[tauri::command]
pub async fn dictation_start(
	app: AppHandle,
	dictation: Service<'_>,
	id: String,
	options: DictationOptions,
) -> AppResult<()> {
	let of = id.clone();
	dictation
		.start(id, options, move |heard| {
			let _ = match heard {
				Heard::Level(level) => {
					app.emit("dictation:level", json!({ "id": of, "level": level }))
				}
				Heard::Ended => app.emit("dictation:ended", json!({ "id": of })),
			};
		})
		.await
}

#[tauri::command]
pub async fn dictation_stop(dictation: Service<'_>, id: String) -> AppResult<String> {
	dictation.stop(&id).await
}

/// `id` absent cancels whatever is running: a renderer that has just loaded
/// knows of no dictation, so a microphone still open is one it lost.
#[tauri::command]
pub fn dictation_cancel(dictation: Service<'_>, id: Option<String>) {
	dictation.cancel(id.as_deref());
}
