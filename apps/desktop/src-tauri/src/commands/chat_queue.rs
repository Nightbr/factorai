//! Messages waiting in Chat (F3, ADR-0116). Each change goes back as a
//! `chat:queue` event with the session's whole queue, never as an answer, so
//! the renderer sees them in the order they were made.

use crate::commands::off_main;
use crate::error::AppResult;
use crate::runtime::State;
use crate::services::chat::ChatMention;
use crate::services::chat_queue::ChatQueue;
use crate::state::AppState;

/// Every queue, for a renderer that has just loaded. A card that was being sent
/// then comes back as failed.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn chat_queues(state: State<'_, AppState>) -> AppResult<Vec<ChatQueue>> {
	let queues = state.queues.clone();
	off_main(move || queues.load()).await
}

/// Rejects what could never be sent, so that the message stays a draft.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn queue_chat(
	state: State<'_, AppState>,
	id: String,
	text: String,
	mentions: Vec<ChatMention>,
) -> AppResult<()> {
	let (queues, terminals) = (state.queues.clone(), state.terminals.clone());
	off_main(move || {
		terminals.check_chat(&id, &text, &mentions)?;
		queues.add(|| terminals.agent_session(&id), &id, &text, &mentions)
	})
	.await
}

/// Take a card before delivering it. Rejects when something else took it, or
/// when the queue is paused or held and `by_hand` is false.
#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn claim_queued_chat(
	state: State<'_, AppState>,
	id: String,
	card_id: String,
	by_hand: bool,
) -> AppResult<()> {
	let (queues, terminals) = (state.queues.clone(), state.terminals.clone());
	off_main(move || queues.claim(|| terminals.agent_session(&id), &id, &card_id, by_hand)).await
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn settle_queued_chat(
	state: State<'_, AppState>,
	card_id: String,
	error: Option<String>,
) -> AppResult<()> {
	let queues = state.queues.clone();
	off_main(move || queues.settle(&card_id, error.as_deref())).await
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn resume_chat_queue(state: State<'_, AppState>, id: String) -> AppResult<()> {
	let (queues, terminals) = (state.queues.clone(), state.terminals.clone());
	off_main(move || queues.resume(|| terminals.agent_session(&id), &id)).await
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn delete_queued_chat(state: State<'_, AppState>, card_id: String) -> AppResult<()> {
	let queues = state.queues.clone();
	off_main(move || queues.delete(&card_id)).await
}

#[cfg_attr(feature = "desktop", tauri::command)]
pub async fn clear_chat_queue(state: State<'_, AppState>, session_id: String) -> AppResult<()> {
	let queues = state.queues.clone();
	off_main(move || queues.clear(&session_id)).await
}
