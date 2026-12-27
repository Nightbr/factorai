//! What a limit's percentage was over its current period and the last few (F36,
//! ADR-0115).
//!
//! No CLI keeps this for us, so factorai saves each answer it gets. It asks for
//! none of its own: a period has nothing for the time the app was closed, and
//! the renderer joins the points there are.
use rusqlite::{params, Connection};
use serde::Serialize;
use tracing::warn;

use crate::db::Db;
use crate::error::AppResult;
use crate::services::usage::{AgentUsage, UsageLimit};

/// The current period and four past ones: what is drawn is what is kept.
const PERIODS: usize = 5;
const MINUTE: i64 = 60_000;
/// How long a limit that no answer has any more is kept: 90 days.
const FORGOTTEN: i64 = 90 * 24 * 60 * MINUTE;

/// One run of a limit, from when it started over to when it does next. Mirrors
/// `UsagePeriod` in `packages/types`.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UsagePeriod {
	/// Epoch milliseconds, as is everything here.
	pub starts_at: i64,
	pub resets_at: i64,
	/// Oldest first, never empty.
	pub points: Vec<UsagePoint>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub struct UsagePoint {
	pub at: i64,
	pub percent: u32,
}

struct Sample {
	id: i64,
	percent: u32,
	resets_at: i64,
	first_at: i64,
	last_at: i64,
}

/// Whether two answers are about the same period. A CLI moves the reset time by
/// seconds from one answer to the next, and Codex with the clock while nothing
/// is used. The next period's is at least a whole window later.
fn same_period(a: i64, b: i64, window: i64) -> bool {
	(a - b).abs() < window / 2
}

/// Save an answer that came at `now`, when it has limits. The answer is good
/// without it, so what goes wrong is only logged: its profile may be gone.
pub fn save(db: &Db, profile_id: &str, usage: &AgentUsage, now: i64) {
	let AgentUsage::Limits { limits } = usage else { return };
	if let Err(error) = db.with_mut(|c| record(c, profile_id, limits, now)) {
		warn!(%error, "could not save usage");
	}
}

/// Save each limit, and drop what will not be drawn.
///
/// Left out: a limit without a length or a reset time, which has no period, and
/// two that nothing tells apart, whose percentages would be mixed.
fn record(
	conn: &mut Connection,
	profile_id: &str,
	limits: &[UsageLimit],
	now: i64,
) -> AppResult<()> {
	let tx = conn.transaction()?;
	for limit in limits {
		let (Some(minutes), Some(resets_at)) = (limit.window_minutes, limit.resets_at) else {
			continue;
		};
		let twin = |l: &&UsageLimit| l.window_minutes == Some(minutes) && l.scope == limit.scope;
		if limits.iter().filter(twin).count() > 1 {
			continue;
		}
		let window = i64::from(minutes) * MINUTE;
		let scope = limit.scope.as_deref();
		match samples(&tx, profile_id, minutes, scope)?.last() {
			Some(last)
				if last.percent == limit.percent
					&& same_period(last.resets_at, resets_at, window) =>
			{
				tx.execute(
					"UPDATE usage_samples SET last_at = ?2, resets_at = ?3 WHERE id = ?1",
					params![last.id, now, resets_at],
				)?;
			}
			_ => {
				tx.execute(
					"INSERT INTO usage_samples
					 (profile_id, window_minutes, scope, percent, resets_at, first_at, last_at)
					 VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?6)",
					params![profile_id, minutes, scope, limit.percent, resets_at, now],
				)?;
			}
		}
		// By period and not by age: nobody uses a five-hour limit at night.
		let all = samples(&tx, profile_id, minutes, scope)?;
		let ids: Vec<i64> = all.iter().map(|s| s.id).collect();
		let drawn: Vec<i64> = runs(all, window).iter().flatten().map(|s| s.id).collect();
		for id in ids.iter().filter(|id| !drawn.contains(id)) {
			tx.execute("DELETE FROM usage_samples WHERE id = ?1", [id])?;
		}
	}
	// A limit the plan no longer has is in no answer, so only time can say.
	tx.execute(
		"DELETE FROM usage_samples WHERE (profile_id, window_minutes, ifnull(scope, '')) IN (
			SELECT profile_id, window_minutes, ifnull(scope, '') FROM usage_samples
			GROUP BY 1, 2, 3 HAVING MAX(last_at) < ?1)",
		[now - FORGOTTEN],
	)?;
	tx.commit()?;
	Ok(())
}

/// One limit's periods, oldest first. The last is the one the latest answer was
/// about. Empty when nothing was saved.
pub fn periods(
	conn: &Connection,
	profile_id: &str,
	window_minutes: u32,
	scope: Option<&str>,
) -> AppResult<Vec<UsagePeriod>> {
	let window = i64::from(window_minutes) * MINUTE;
	let runs = runs(samples(conn, profile_id, window_minutes, scope)?, window);
	Ok(runs.iter().filter_map(|run| period_of(run, window)).collect())
}

/// All that is saved of one limit, oldest first.
fn samples(
	conn: &Connection,
	profile_id: &str,
	window_minutes: u32,
	scope: Option<&str>,
) -> AppResult<Vec<Sample>> {
	let mut stmt = conn.prepare(
		"SELECT id, percent, resets_at, first_at, last_at FROM usage_samples
		 WHERE profile_id = ?1 AND window_minutes = ?2 AND scope IS ?3
		 ORDER BY last_at, id",
	)?;
	let rows = stmt.query_map(params![profile_id, window_minutes, scope], |row| {
		Ok(Sample {
			id: row.get(0)?,
			percent: row.get(1)?,
			resets_at: row.get(2)?,
			first_at: row.get(3)?,
			last_at: row.get(4)?,
		})
	})?;
	Ok(rows.collect::<Result<_, _>>()?)
}

/// The samples of each period that is drawn.
fn runs(samples: Vec<Sample>, window: i64) -> Vec<Vec<Sample>> {
	let mut runs: Vec<Vec<Sample>> = Vec::new();
	for sample in samples {
		let last = runs.last().and_then(|run| run.last());
		if last.is_some_and(|last| !same_period(last.resets_at, sample.resets_at, window)) {
			// The one before is a past period now, if it ever was one.
			runs.pop_if(|run| never_started(run, window));
			runs.push(Vec::new());
		} else if last.is_none() {
			runs.push(Vec::new());
		}
		if let Some(run) = runs.last_mut() {
			run.push(sample);
		}
	}
	runs.split_off(runs.len().saturating_sub(PERIODS))
}

/// Whether nothing was used and the reset time was still moving with the clock:
/// a whole window after the last answer. Codex starts a period at its first use.
fn never_started(run: &[Sample], window: i64) -> bool {
	run.iter().all(|s| s.percent == 0)
		&& run.last().is_some_and(|s| (s.resets_at - window - s.last_at).abs() < MINUTE)
}

fn period_of(run: &[Sample], window: i64) -> Option<UsagePeriod> {
	// The latest answer's: an unused Codex limit starts when it is first used.
	let resets_at = run.last()?.resets_at;
	let starts_at = resets_at - window;
	let mut points: Vec<UsagePoint> = Vec::new();
	for sample in run {
		// It stood at this number since before the period began.
		let first = sample.first_at.max(starts_at);
		for at in [first, sample.last_at] {
			let seen = points.last().is_some_and(|p| p.at == at && p.percent == sample.percent);
			if (starts_at..=resets_at).contains(&at) && !seen {
				points.push(UsagePoint { at, percent: sample.percent });
			}
		}
	}
	(!points.is_empty()).then_some(UsagePeriod { starts_at, resets_at, points })
}

#[cfg(test)]
mod tests {
	use super::*;
	use tempfile::TempDir;

	const HOUR: i64 = 60 * MINUTE;
	const WINDOW: i64 = 5 * HOUR;
	/// When the first period of a test starts.
	const T0: i64 = 1_800_000_000_000;

	fn db() -> (TempDir, Db) {
		let tmp = TempDir::new().expect("tempdir");
		let db = Db::open(tmp.path()).expect("open db");
		db.with(|c| {
			for id in ["work", "home"] {
				c.execute(
					"INSERT INTO profiles (id, agent, name, config_dir, is_default, created_at)
					 VALUES (?1, 'claude', ?1, ?1, 0, 0)",
					[id],
				)?;
			}
			Ok(())
		})
		.expect("profiles");
		(tmp, db)
	}

	fn limit(percent: u32, resets_at: i64) -> UsageLimit {
		UsageLimit { window_minutes: Some(300), scope: None, percent, resets_at: Some(resets_at) }
	}

	fn save(db: &Db, limits: &[UsageLimit], now: i64) {
		db.with_mut(|c| record(c, "work", limits, now)).expect("record");
	}

	fn read(db: &Db, scope: Option<&str>) -> Vec<UsagePeriod> {
		db.read(|c| periods(c, "work", 300, scope)).expect("periods")
	}

	fn rows(db: &Db) -> i64 {
		db.read(|c| Ok(c.query_row("SELECT COUNT(*) FROM usage_samples", [], |r| r.get(0))?))
			.expect("count")
	}

	fn points(period: &UsagePeriod) -> Vec<(i64, u32)> {
		period.points.iter().map(|p| (p.at - period.starts_at, p.percent)).collect()
	}

	#[test]
	fn the_same_percentage_makes_one_row_longer() {
		let (_tmp, db) = db();
		let reset = T0 + WINDOW;
		for minute in [10, 15, 20] {
			save(&db, &[limit(12, reset)], T0 + minute * MINUTE);
		}
		save(&db, &[limit(14, reset)], T0 + 25 * MINUTE);
		assert_eq!(rows(&db), 2);
		let read = read(&db, None);
		assert_eq!(read.len(), 1);
		assert_eq!((read[0].starts_at, read[0].resets_at), (T0, reset));
		assert_eq!(points(&read[0]), [(10 * MINUTE, 12), (20 * MINUTE, 12), (25 * MINUTE, 14)]);
	}

	#[test]
	fn a_reset_time_that_moves_by_seconds_is_the_same_period() {
		let (_tmp, db) = db();
		let reset = T0 + WINDOW;
		save(&db, &[limit(12, reset)], T0 + HOUR);
		save(&db, &[limit(12, reset + 900)], T0 + 2 * HOUR);
		save(&db, &[limit(20, reset - 40_000)], T0 + 3 * HOUR);
		assert_eq!(rows(&db), 2);
		assert_eq!(read(&db, None).len(), 1);
	}

	#[test]
	fn the_next_period_starts_a_new_line_even_at_the_same_percentage() {
		let (_tmp, db) = db();
		save(&db, &[limit(12, T0 + WINDOW)], T0 + 4 * HOUR);
		save(&db, &[limit(12, T0 + 2 * WINDOW)], T0 + 6 * HOUR);
		let read = read(&db, None);
		assert_eq!(read.iter().map(|p| p.starts_at).collect::<Vec<_>>(), [T0, T0 + WINDOW]);
		assert_eq!(points(&read[1]), [(HOUR, 12)]);
	}

	/// Codex's reset time is five hours from now for as long as nothing is used.
	#[test]
	fn an_unused_limit_that_keeps_moving_starts_when_it_is_first_used() {
		let (_tmp, db) = db();
		for minutes in (0..=600).step_by(5) {
			let now = T0 + minutes * MINUTE;
			save(&db, &[limit(0, now + WINDOW)], now);
		}
		let used = T0 + 600 * MINUTE;
		save(&db, &[limit(3, used + WINDOW)], used + 5 * MINUTE);
		assert_eq!(rows(&db), 2);
		let read = read(&db, None);
		assert_eq!(read.len(), 1);
		assert_eq!(read[0].starts_at, used);
		assert_eq!(points(&read[0]), [(0, 0), (5 * MINUTE, 3)]);
	}

	#[test]
	fn keeps_and_reads_the_current_period_and_four_past_ones() {
		let (_tmp, db) = db();
		for n in 0..12 {
			let start = T0 + n * WINDOW;
			save(&db, &[limit(10 + n as u32, start + WINDOW)], start + HOUR);
		}
		let read = read(&db, None);
		assert_eq!(
			read.iter().map(|p| p.points[0].percent).collect::<Vec<_>>(),
			[17, 18, 19, 20, 21]
		);
		assert_eq!(rows(&db), 5);
	}

	/// Two sessions a day: the last four are from the day before and the one
	/// before that, however long ago the weekend makes it.
	#[test]
	fn a_night_or_a_weekend_does_not_cost_a_past_period() {
		let (_tmp, db) = db();
		let mut starts = Vec::new();
		for day in [0, 1, 2, 3, 4, 7] {
			for hour in [9, 14] {
				let start = T0 + (day * 24 + hour) * HOUR;
				starts.push(start);
				for step in 1..5 {
					save(&db, &[limit(step * 10, start + WINDOW)], start + i64::from(step) * HOUR);
				}
			}
		}
		let read = read(&db, None);
		assert_eq!(read.iter().map(|p| p.starts_at).collect::<Vec<_>>(), starts[7..]);
		// Whole, not from the middle on.
		assert!(read.iter().all(|p| p.points.len() == 4), "{read:?}");
		assert_eq!(rows(&db), 20);
	}

	/// Asked once a day, an unused Codex limit has a new reset time each time.
	#[test]
	fn a_period_that_never_started_is_not_a_past_one() {
		let (_tmp, db) = db();
		save(&db, &[limit(30, T0 + WINDOW)], T0 + HOUR);
		for day in 1..9 {
			let now = T0 + day * 24 * HOUR;
			save(&db, &[limit(0, now + WINDOW + 800)], now);
		}
		let read = read(&db, None);
		assert_eq!(read.iter().map(|p| p.points[0].percent).collect::<Vec<_>>(), [30, 0]);
		assert_eq!(rows(&db), 2);
	}

	/// Nothing used all week is a fact about that week, when the vendor's weeks
	/// are fixed.
	#[test]
	fn a_past_period_with_nothing_used_is_kept() {
		let (_tmp, db) = db();
		save(&db, &[limit(0, T0 + WINDOW)], T0 + HOUR);
		save(&db, &[limit(0, T0 + WINDOW)], T0 + 4 * HOUR);
		save(&db, &[limit(5, T0 + 2 * WINDOW)], T0 + 6 * HOUR);
		assert_eq!(read(&db, None).len(), 2);
	}

	#[test]
	fn an_answer_is_saved_and_one_that_cannot_be_costs_nothing() {
		let (_tmp, db) = db();
		let usage = AgentUsage::Limits { limits: vec![limit(12, T0 + WINDOW)] };
		super::save(&db, "work", &usage, T0 + HOUR);
		assert_eq!(rows(&db), 1);
		super::save(&db, "work", &AgentUsage::SignedOut, T0 + HOUR);
		super::save(&db, "deleted", &usage, T0 + HOUR);
		assert_eq!(rows(&db), 1);
	}

	#[test]
	fn a_limit_the_plan_no_longer_has_goes_too() {
		let (_tmp, db) = db();
		let old = UsageLimit { scope: Some("Opus".into()), ..limit(50, T0 + WINDOW) };
		save(&db, &[old], T0);
		save(&db, &[limit(1, T0 + FORGOTTEN)], T0 + FORGOTTEN - HOUR);
		assert_eq!(rows(&db), 2);
		save(&db, &[limit(2, T0 + FORGOTTEN)], T0 + FORGOTTEN + 1);
		assert_eq!(read(&db, Some("Opus")), []);
		assert_eq!(rows(&db), 2);
	}

	#[test]
	fn limits_and_profiles_are_kept_apart() {
		let (_tmp, db) = db();
		let opus = UsageLimit { scope: Some("Opus".into()), ..limit(63, T0 + WINDOW) };
		save(&db, &[limit(12, T0 + WINDOW), opus], T0);
		db.with_mut(|c| record(c, "home", &[limit(99, T0 + WINDOW)], T0)).expect("record");
		assert_eq!(points(&read(&db, None)[0]), [(0, 12)]);
		assert_eq!(points(&read(&db, Some("Opus"))[0]), [(0, 63)]);
	}

	#[test]
	fn a_limit_without_a_period_or_a_name_of_its_own_is_not_saved() {
		let (_tmp, db) = db();
		let endless = UsageLimit { resets_at: None, ..limit(12, 0) };
		let unknown = UsageLimit { window_minutes: None, ..limit(12, T0) };
		save(&db, &[endless, unknown], T0);
		save(&db, &[limit(12, T0 + WINDOW), limit(40, T0 + WINDOW)], T0);
		assert_eq!(rows(&db), 0);
	}

	#[test]
	fn a_deleted_profile_takes_its_history_with_it() {
		let (_tmp, db) = db();
		save(&db, &[limit(12, T0 + WINDOW)], T0);
		db.with(|c| Ok(c.execute("DELETE FROM profiles WHERE id = 'work'", [])?)).expect("delete");
		assert_eq!(rows(&db), 0);
		// The answer of a CLI that was still out when its profile went.
		assert!(db.with_mut(|c| record(c, "work", &[limit(13, T0 + WINDOW)], T0)).is_err());
	}
}
