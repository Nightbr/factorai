//! Messages waiting for the agent's next ready prompt (F3, ADR-0116).
//!
//! The rows are the queue. The renderer delivers a card, because an image is
//! confirmed on the terminal's screen, and it must claim the card here first.
//! So two triggers for one prompt write one message, and a card whose delivery
//! was cut short is never written again by itself.

use std::collections::HashSet;
use std::sync::Arc;

use parking_lot::Mutex;
use rusqlite::{params, Connection, OptionalExtension as _, Transaction};
use serde::{Deserialize, Serialize};

use crate::db::Db;
use crate::error::{AppError, AppResult};

const MAX_CARDS: usize = 50;

/// A reference as the composer holds it. Unlike `ide::protocol::Mention` it
/// keeps whether a human picked it from outside the checkout (ADR-0104).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedMention {
	pub path: String,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub line_start: Option<u32>,
	#[serde(default, skip_serializing_if = "Option::is_none")]
	pub line_end: Option<u32>,
	#[serde(default, skip_serializing_if = "std::ops::Not::not")]
	pub external_image: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum CardState {
	Waiting,
	/// Claimed. Its bytes may be in the terminal.
	Sending,
	Failed,
}

/// Why a queue stopped after a turn.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum QueuePause {
	Interrupted,
	Failed,
}

impl QueuePause {
	fn as_str(self) -> &'static str {
		match self {
			Self::Interrupted => "interrupted",
			Self::Failed => "failed",
		}
	}
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct QueuedCard {
	pub id: String,
	pub text: String,
	pub mentions: Vec<QueuedMention>,
	pub state: CardState,
	pub error: Option<String>,
}

/// A session's whole queue, as `chat:queue` and `chat_queues` carry it. One
/// with no cards has just been emptied.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ChatQueue {
	pub session_id: String,
	pub terminal_id: Option<String>,
	pub paused: Option<QueuePause>,
	pub cards: Vec<QueuedCard>,
}

type ChangedCb = Arc<dyn Fn(ChatQueue) + Send + Sync>;

pub struct ChatQueues {
	db: Db,
	/// Held from a write to its announcement, so the events leave in the order
	/// of the rows. The database lock is not, as an emit can block.
	order: Mutex<()>,
	on_change: ChangedCb,
}

fn changed() -> AppError {
	AppError::InvalidInput("The queue changed.".into())
}

impl ChatQueues {
	pub fn new(db: Db, on_change: ChangedCb) -> Self {
		Self { db, order: Mutex::new(()), on_change }
	}

	/// Every queue, for a renderer that has just loaded. Whatever was being
	/// sent then has lost its sender, and no evidence says how far it got.
	pub fn load(&self) -> AppResult<Vec<ChatQueue>> {
		let _order = self.order.lock();
		self.db.with_mut(|conn| {
			let tx = conn.transaction()?;
			tx.execute(
				"UPDATE chat_queue_cards SET state = 'failed', error = ?1 WHERE state = 'sending'",
				["This message may have been sent. Check the conversation first."],
			)?;
			let sessions = tx
				.prepare("SELECT DISTINCT session_id FROM chat_queue_cards")?
				.query_map([], |r| r.get::<_, String>(0))?
				.collect::<Result<Vec<_>, _>>()?;
			let queues =
				sessions.iter().map(|id| read(&tx, id)).collect::<AppResult<Vec<ChatQueue>>>()?;
			tx.commit()?;
			Ok(queues)
		})
	}

	/// Add a message at the end, already checked by `chat::check`. A first card
	/// starts a queue that runs. One that is paused or held stays so.
	pub fn add(
		&self,
		session: impl FnOnce() -> AppResult<String>,
		terminal_id: &str,
		text: &str,
		mentions: &[QueuedMention],
	) -> AppResult<()> {
		let mentions =
			serde_json::to_string(mentions).map_err(|e| AppError::Process(e.to_string()))?;
		self.change(session, |tx, session_id| {
			let count: usize = tx.query_row(
				"SELECT count(*) FROM chat_queue_cards WHERE session_id = ?1",
				[session_id],
				|r| r.get(0),
			)?;
			if count >= MAX_CARDS {
				return Err(AppError::InvalidInput(format!(
					"Queue at most {MAX_CARDS} messages in a session."
				)));
			}
			tx.execute(
				"INSERT OR IGNORE INTO chat_queues(session_id, terminal_id) VALUES (?1, ?2)",
				[session_id, terminal_id],
			)?;
			tx.execute(
				"INSERT INTO chat_queue_cards(id, session_id, position, text, mentions, state)
				 SELECT ?1, ?2, coalesce(max(position), 0) + 1, ?3, ?4, 'waiting'
				 FROM chat_queue_cards WHERE session_id = ?2",
				params![uuid::Uuid::new_v4().to_string(), session_id, text, mentions],
			)?;
			Ok(())
		})
	}

	/// Take a card before writing any of it. By itself the queue takes only its
	/// first card, and only while it runs in this terminal. `by_hand` is a
	/// human's Send or Retry, which takes any card and leaves a pause in place.
	pub fn claim(
		&self,
		session: impl FnOnce() -> AppResult<String>,
		terminal_id: &str,
		card_id: &str,
		by_hand: bool,
	) -> AppResult<()> {
		self.change(session, |tx, session_id| {
			let queue = read(tx, session_id)?;
			let runs = queue.paused.is_none() && queue.terminal_id.as_deref() == Some(terminal_id);
			let next = queue
				.cards
				.first()
				.is_some_and(|card| card.id == card_id && card.state == CardState::Waiting);
			let known = queue.cards.iter().any(|card| card.id == card_id);
			let sending = queue.cards.iter().any(|card| card.state == CardState::Sending);
			if sending || !known || !(by_hand || (runs && next)) {
				return Err(changed());
			}
			tx.execute(
				"UPDATE chat_queue_cards SET state = 'sending', error = NULL WHERE id = ?1",
				[card_id],
			)?;
			Ok(())
		})
	}

	/// The end of a delivery: the card goes, or stays with the reason.
	pub fn settle(&self, card_id: &str, error: Option<&str>) -> AppResult<()> {
		self.change(
			|| self.session_of(card_id),
			|tx, _| {
				match error {
					None => tx.execute(
						"DELETE FROM chat_queue_cards WHERE id = ?1 AND state = 'sending'",
						[card_id],
					)?,
					Some(error) => tx.execute(
						"UPDATE chat_queue_cards SET state = 'failed', error = ?2
					 WHERE id = ?1 AND state = 'sending'",
						[card_id, error],
					)?,
				};
				Ok(())
			},
		)
	}

	/// Run again, in the terminal the session has now.
	pub fn resume(
		&self,
		session: impl FnOnce() -> AppResult<String>,
		terminal_id: &str,
	) -> AppResult<()> {
		self.change(session, |tx, session_id| {
			tx.execute(
				"UPDATE chat_queues SET terminal_id = ?2, paused = NULL WHERE session_id = ?1",
				[session_id, terminal_id],
			)?;
			Ok(())
		})
	}

	/// Delete one card. A claimed one is already on its way.
	pub fn delete(&self, card_id: &str) -> AppResult<()> {
		self.change(
			|| self.session_of(card_id),
			|tx, _| {
				let gone = tx.execute(
					"DELETE FROM chat_queue_cards WHERE id = ?1 AND state != 'sending'",
					[card_id],
				)?;
				if gone == 0 {
					return Err(changed());
				}
				Ok(())
			},
		)
	}

	pub fn clear(&self, session_id: &str) -> AppResult<()> {
		self.change(
			|| Ok(session_id.to_owned()),
			|tx, session_id| {
				tx.execute(
					"DELETE FROM chat_queue_cards WHERE session_id = ?1 AND state != 'sending'",
					[session_id],
				)?;
				Ok(())
			},
		)
	}

	/// A turn in this terminal was interrupted or failed. Written before the
	/// status that shows the prompt goes out, so nothing can be claimed between.
	pub fn pause(&self, terminal_id: &str, reason: QueuePause) -> AppResult<()> {
		let _order = self.order.lock();
		let session = self.db.with(|conn| {
			Ok(conn
				.query_row(
					"SELECT session_id FROM chat_queues WHERE terminal_id = ?1",
					[terminal_id],
					|r| r.get::<_, String>(0),
				)
				.optional()?)
		})?;
		let Some(session_id) = session else { return Ok(()) };
		self.write(&session_id, |tx, _| {
			tx.execute(
				"UPDATE chat_queues SET paused = ?2 WHERE terminal_id = ?1",
				[terminal_id, reason.as_str()],
			)?;
			Ok(())
		})
	}

	/// The cards follow a session to the id its agent gave it (ADR-0062).
	pub fn adopt(&self, from: &str, to: &str) -> AppResult<()> {
		let _order = self.order.lock();
		let moved = self.db.with_mut(|conn| {
			let tx = conn.transaction()?;
			tx.execute(
				"UPDATE OR IGNORE chat_queues SET session_id = ?2 WHERE session_id = ?1",
				[from, to],
			)?;
			tx.execute("DELETE FROM chat_queues WHERE session_id = ?1", [from])?;
			// A message queued between the agent's new id and this call is already
			// there, and it is the later one.
			let cards = tx.execute(
				"UPDATE chat_queue_cards SET session_id = ?2, position = position -
				 (SELECT max(position) FROM chat_queue_cards WHERE session_id = ?1)
				 WHERE session_id = ?1",
				[from, to],
			)?;
			let queues = [read(&tx, to)?, read(&tx, from)?];
			tx.commit()?;
			Ok((cards > 0).then_some(queues))
		})?;
		for queue in moved.into_iter().flatten() {
			(self.on_change)(queue);
		}
		Ok(())
	}

	fn session_of(&self, card_id: &str) -> AppResult<String> {
		self.db.with(|conn| {
			conn.query_row(
				"SELECT session_id FROM chat_queue_cards WHERE id = ?1",
				[card_id],
				|r| r.get(0),
			)
			.optional()?
			.ok_or_else(changed)
		})
	}

	/// `session` is asked under the lock that `adopt` takes too. Read before it,
	/// an id could be the one the session just left (ADR-0062).
	fn change(
		&self,
		session: impl FnOnce() -> AppResult<String>,
		write: impl FnOnce(&Transaction<'_>, &str) -> AppResult<()>,
	) -> AppResult<()> {
		let _order = self.order.lock();
		self.write(&session()?, write)
	}

	/// One change and its announcement. The caller holds `order`.
	fn write(
		&self,
		session_id: &str,
		write: impl FnOnce(&Transaction<'_>, &str) -> AppResult<()>,
	) -> AppResult<()> {
		let queue = self.db.with_mut(|conn| {
			let tx = conn.transaction()?;
			write(&tx, session_id)?;
			// An emptied queue forgets its pause: the next card starts fresh.
			tx.execute(
				"DELETE FROM chat_queues WHERE session_id = ?1
				 AND NOT EXISTS (SELECT 1 FROM chat_queue_cards WHERE session_id = ?1)",
				[session_id],
			)?;
			let queue = read(&tx, session_id)?;
			tx.commit()?;
			Ok(queue)
		})?;
		(self.on_change)(queue);
		Ok(())
	}
}

fn read(conn: &Connection, session_id: &str) -> AppResult<ChatQueue> {
	let row = conn
		.query_row(
			"SELECT terminal_id, paused FROM chat_queues WHERE session_id = ?1",
			[session_id],
			|r| Ok((r.get::<_, String>(0)?, r.get::<_, Option<String>>(1)?)),
		)
		.optional()?;
	let (terminal_id, paused) = row.map_or((None, None), |(id, paused)| (Some(id), paused));
	let cards = conn
		.prepare_cached(
			"SELECT id, text, mentions, state, error FROM chat_queue_cards
			 WHERE session_id = ?1 ORDER BY position",
		)?
		.query_map([session_id], |r| {
			Ok(QueuedCard {
				id: r.get(0)?,
				text: r.get(1)?,
				mentions: mentions_of(&r.get::<_, String>(2)?),
				state: match r.get::<_, String>(3)?.as_str() {
					"waiting" => CardState::Waiting,
					"sending" => CardState::Sending,
					_ => CardState::Failed,
				},
				error: r.get(4)?,
			})
		})?
		.collect::<Result<_, _>>()?;
	Ok(ChatQueue {
		session_id: session_id.to_owned(),
		terminal_id,
		paused: match paused.as_deref() {
			Some("interrupted") => Some(QueuePause::Interrupted),
			Some(_) => Some(QueuePause::Failed),
			None => None,
		},
		cards,
	})
}

fn mentions_of(json: &str) -> Vec<QueuedMention> {
	serde_json::from_str(json).unwrap_or_default()
}

/// Forget a deleted session's cards. Called wherever a session's rows are dropped.
pub fn forget_session(tx: &Transaction<'_>, session_id: &str) -> rusqlite::Result<()> {
	tx.execute("DELETE FROM chat_queue_cards WHERE session_id = ?1", [session_id])?;
	tx.execute("DELETE FROM chat_queues WHERE session_id = ?1", [session_id])?;
	Ok(())
}

/// Every path a waiting card refers to, which the pasted-image sweep must keep
/// however old it is (ADR-0109, ADR-0116).
pub fn referenced_paths(db: &Db) -> AppResult<HashSet<String>> {
	db.with(|conn| {
		let cards = conn
			.prepare("SELECT mentions FROM chat_queue_cards")?
			.query_map([], |r| r.get::<_, String>(0))?
			.collect::<Result<Vec<_>, _>>()?;
		Ok(cards.iter().flat_map(|json| mentions_of(json)).map(|item| item.path).collect())
	})
}

#[cfg(test)]
mod tests {
	use super::*;

	type Seen = Arc<Mutex<Vec<ChatQueue>>>;

	fn queues() -> AppResult<(ChatQueues, Db, Seen)> {
		let tmp = tempfile::tempdir()?;
		// The open connection keeps the file: nothing here reopens it.
		let db = Db::open(&tmp.keep())?;
		let seen = Seen::default();
		let sink = seen.clone();
		let queues = ChatQueues::new(db.clone(), Arc::new(move |q| sink.lock().push(q)));
		Ok((queues, db, seen))
	}

	fn id(session: &str) -> impl FnOnce() -> AppResult<String> + '_ {
		move || Ok(session.to_owned())
	}

	fn last(seen: &Seen) -> ChatQueue {
		seen.lock().last().cloned().expect("an event")
	}

	fn texts(queue: &ChatQueue) -> Vec<&str> {
		queue.cards.iter().map(|c| c.text.as_str()).collect()
	}

	fn image(path: &str) -> QueuedMention {
		QueuedMention { path: path.into(), line_start: None, line_end: None, external_image: true }
	}

	#[test]
	fn cards_are_claimed_once_and_in_order() -> AppResult<()> {
		let (q, _db, seen) = queues()?;
		q.add(id("s"), "pty", "one", &[])?;
		q.add(id("s"), "pty", "two", &[image("/a.png")])?;
		let queue = last(&seen);
		assert_eq!(texts(&queue), ["one", "two"]);
		assert_eq!(queue.cards[1].mentions, [image("/a.png")]);
		let ids: Vec<_> = queue.cards.iter().map(|c| c.id.clone()).collect();
		assert!(q.claim(id("s"), "pty", &ids[1], false).is_err(), "not the first");
		assert!(q.claim(id("s"), "other", &ids[0], false).is_err(), "another terminal");
		q.claim(id("s"), "pty", &ids[0], false)?;
		assert!(q.claim(id("s"), "pty", &ids[0], false).is_err(), "a second trigger");
		assert!(q.claim(id("s"), "pty", &ids[1], true).is_err(), "one at a time");
		assert!(q.delete(&ids[0]).is_err(), "already on its way");
		q.settle(&ids[0], None)?;
		assert_eq!(texts(&last(&seen)), ["two"]);
		q.claim(id("s"), "pty", &ids[1], false)?;
		q.settle(&ids[1], None)?;
		let empty = last(&seen);
		assert!(empty.cards.is_empty() && empty.terminal_id.is_none());
		Ok(())
	}

	#[test]
	fn a_failed_card_keeps_its_place_until_a_human_retries_it() -> AppResult<()> {
		let (q, _db, seen) = queues()?;
		q.add(id("s"), "pty", "one", &[])?;
		q.add(id("s"), "pty", "two", &[])?;
		let ids: Vec<_> = last(&seen).cards.into_iter().map(|c| c.id).collect();
		q.claim(id("s"), "pty", &ids[0], false)?;
		q.settle(&ids[0], Some("Check Terminal."))?;
		let queue = last(&seen);
		assert_eq!(queue.cards[0].state, CardState::Failed);
		assert_eq!(queue.cards[0].error.as_deref(), Some("Check Terminal."));
		assert!(q.claim(id("s"), "pty", &ids[0], false).is_err());
		assert!(q.claim(id("s"), "pty", &ids[1], false).is_err(), "nothing passes it");
		q.claim(id("s"), "pty", &ids[0], true)?;
		assert_eq!(last(&seen).cards[0].error, None);
		Ok(())
	}

	#[test]
	fn a_pause_stops_the_queue_but_not_a_human() -> AppResult<()> {
		let (q, _db, seen) = queues()?;
		q.pause("pty", QueuePause::Failed)?;
		assert!(seen.lock().is_empty(), "nothing waits there");
		q.add(id("s"), "pty", "one", &[])?;
		q.add(id("s"), "pty", "two", &[])?;
		q.pause("pty", QueuePause::Interrupted)?;
		q.add(id("s"), "pty", "three", &[])?;
		let queue = last(&seen);
		assert_eq!(queue.paused, Some(QueuePause::Interrupted));
		assert!(q.claim(id("s"), "pty", &queue.cards[0].id, false).is_err());
		q.claim(id("s"), "pty", &queue.cards[1].id, true)?;
		q.settle(&queue.cards[1].id, None)?;
		assert_eq!(last(&seen).paused, Some(QueuePause::Interrupted));
		q.resume(id("s"), "pty")?;
		q.claim(id("s"), "pty", &queue.cards[0].id, false)?;
		q.settle(&queue.cards[0].id, None)?;
		// An emptied queue forgets the pause.
		q.pause("pty", QueuePause::Failed)?;
		q.clear("s")?;
		q.add(id("s"), "pty", "four", &[])?;
		assert_eq!(last(&seen).paused, None);
		Ok(())
	}

	#[test]
	fn a_restart_holds_the_queue_and_a_cut_delivery_is_not_repeated() -> AppResult<()> {
		let (q, _db, seen) = queues()?;
		q.add(id("s"), "before", "one", &[])?;
		q.add(id("s"), "before", "two", &[])?;
		let ids: Vec<_> = last(&seen).cards.into_iter().map(|c| c.id).collect();
		q.claim(id("s"), "before", &ids[0], false)?;
		let queue = q.load()?.remove(0);
		assert_eq!(queue.cards[0].state, CardState::Failed);
		assert!(queue.cards[0].error.as_deref().is_some_and(|e| e.contains("may have been sent")));
		q.delete(&ids[0])?;
		assert!(q.claim(id("s"), "after", &ids[1], false).is_err());
		q.pause("after", QueuePause::Failed)?;
		q.resume(id("s"), "after")?;
		q.claim(id("s"), "after", &ids[1], false)
	}

	#[test]
	fn cards_follow_their_session_and_go_with_it() -> AppResult<()> {
		let (q, db, seen) = queues()?;
		q.adopt("none", "thread")?;
		assert!(seen.lock().is_empty());
		q.add(id("new"), "pty", "one", &[image("/pasted.png")])?;
		q.adopt("new", "thread")?;
		let moved: Vec<_> = seen.lock()[1..].to_vec();
		assert_eq!((moved[0].session_id.as_str(), texts(&moved[0])), ("thread", vec!["one"]));
		assert_eq!((moved[1].session_id.as_str(), moved[1].cards.len()), ("new", 0));
		assert!(referenced_paths(&db)?.contains("/pasted.png"));
		db.with_mut(|conn| {
			let tx = conn.transaction()?;
			forget_session(&tx, "thread")?;
			tx.commit()?;
			Ok(())
		})?;
		assert!(q.load()?.is_empty());
		assert!(referenced_paths(&db)?.is_empty());
		Ok(())
	}

	/// The session's id changes before its rows do, so a message can be queued
	/// under the new one first.
	#[test]
	fn an_adoption_keeps_the_order_and_never_splits_a_queue() -> AppResult<()> {
		let (q, _db, seen) = queues()?;
		let q = Arc::new(q);
		q.add(id("new"), "pty", "one", &[])?;
		q.add(id("new"), "pty", "two", &[])?;
		q.add(id("thread"), "pty", "three", &[])?;
		q.adopt("new", "thread")?;
		let all = q.load()?;
		assert_eq!(all.len(), 1);
		assert_eq!(texts(&all[0]), ["one", "two", "three"]);
		// While a change asks which session it is for, no adoption gets past it.
		let (other, asked) = (q.clone(), std::sync::mpsc::channel());
		let mut adopting = None;
		q.add(
			|| {
				adopting = Some(std::thread::spawn(move || {
					let _ = asked.0.send(());
					other.adopt("thread", "own")
				}));
				let _ = asked.1.recv();
				std::thread::sleep(std::time::Duration::from_millis(50));
				Ok("thread".into())
			},
			"pty",
			"four",
			&[],
		)?;
		adopting.expect("asked").join().expect("no panic")?;
		let moved = seen.lock().iter().rev().find(|q| q.session_id == "own").cloned();
		assert_eq!(texts(&moved.expect("moved")), ["one", "two", "three", "four"]);
		Ok(())
	}

	#[test]
	fn a_queue_ends_at_fifty() -> AppResult<()> {
		let (q, _db, _seen) = queues()?;
		for n in 0..MAX_CARDS {
			q.add(id("s"), "pty", &n.to_string(), &[])?;
		}
		assert!(q.add(id("s"), "pty", "one more", &[]).is_err());
		q.add(id("other"), "pty2", "fine", &[])
	}
}
