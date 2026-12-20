//! The Linear connection behind Settings › Integrations (F11, F34, ADR-0094).
//!
//! None of these fails for a refused key, an offline network or a locked
//! keychain: those are states in the payload. The key goes in through
//! `linear_connect` and no command hands it back.

use crate::commands::off_main;
use crate::error::AppResult;
use crate::models::LinearStatus;
use crate::runtime::State;
use crate::services::linear;
use crate::state::AppState;

/// Whether Linear answers for the stored key. Opens the keychain and reaches
/// the network, so it is asked when the section opens and never at launch.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn linear_status(state: State<'_, AppState>) -> AppResult<LinearStatus> {
	linear::status(state.db.clone(), state.secrets.clone(), &state.linear).await
}

/// Check a personal API key with Linear and keep it. Nothing is stored unless
/// the answer is `connected`.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn linear_connect(state: State<'_, AppState>, key: String) -> AppResult<LinearStatus> {
	let (db, secrets) = (state.db.clone(), state.secrets.clone());
	linear::connect(db, secrets, &state.linear, key, crate::epoch_ms()).await
}

/// Forget the workspace and delete the key.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn linear_disconnect(state: State<'_, AppState>) -> AppResult<LinearStatus> {
	let (db, secrets) = (state.db.clone(), state.secrets.clone());
	let status = off_main(move || linear::disconnect(&db, &secrets)).await;
	// After the row went: a poll that was reading the key would remember it again.
	state.linear.forget_key();
	status
}
