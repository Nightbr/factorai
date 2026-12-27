//! What a limit's percentage was over its current period and the last few (F36,
//! ADR-0113).
//!
//! No CLI keeps this for us, so factorai saves each answer it gets. It asks for
//! none of its own: a period has nothing for the time the app was closed, and
//! the renderer joins the points there are.
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::Serialize;

use crate::error::AppResult;
use crate::services::usage::UsageLimit;

/// The current period and four past ones: what is drawn is what is kept.
const PERIODS: usize = 5;
const MINUTE: i64 = 60_000;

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

impl Sample {
	const COLUMNS: &'static str = "id, percent, resets_at, first_at, last_at";

	fn from_row(row: &Row) -> rusqlite::Result<Self> {
		Ok(Self {
			id: row.get(0)?,
			percent: row.get(1)?,
			resets_at: row.get(2)?,
			first_at: row.get(3)?,
			last_at: row.get(4)?,
		})
	}
}

/// Whether two answers are about the same period. A CLI moves the reset time by
/// seconds from one answer to the next, and Codex by minutes while nothing is
/// used. The next period's is at least a whole window later.
fn same_period(a: i64, b: i64, window: i64) -> bool {
	(a - b).abs() < window / 2
}

/// Save an answer that came at `now`, and drop what is too old to be drawn.
///
/// Left out: a limit without a length or a reset time, which has no period, and
/// two that nothing tells apart, whose percentages would be mixed.
pub fn record(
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
		let last = tx
			.query_row(
				&format!(
					"SELECT {} FROM usage_samples
					 WHERE profile_id = ?1 AND window_minutes = ?2 AND scope IS ?3
					 ORDER BY last_at DESC, id DESC LIMIT 1",
					Sample::COLUMNS
				),
				params![profile_id, minutes, limit.scope],
				Sample::from_row,
			)
			.optional()?;
		match last {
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
					params![profile_id, minutes, limit.scope, limit.percent, resets_at, now],
				)?;
			}
		}
	}
	// Every limit's, so that one a plan no longer has goes too.
	tx.execute(
		"DELETE FROM usage_samples WHERE last_at < ?1 - window_minutes * ?2",
		params![now, PERIODS as i64 * MINUTE],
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
	let mut stmt = conn.prepare(&format!(
		"SELECT {} FROM usage_samples
		 WHERE profile_id = ?1 AND window_minutes = ?2 AND scope IS ?3
		 ORDER BY last_at, id",
		Sample::COLUMNS
	))?;
	let samples = stmt
		.query_map(params![profile_id, window_minutes, scope], Sample::from_row)?
		.collect::<Result<Vec<_>, _>>()?;

	let mut runs: Vec<Vec<Sample>> = Vec::new();
	for sample in samples {
		match runs.last_mut() {
			Some(run)
				if run
					.last()
					.is_some_and(|s| same_period(s.resets_at, sample.resets_at, window)) =>
			{
				run.push(sample)
			}
			_ => runs.push(vec![sample]),
		}
	}
	let mut periods: Vec<_> = runs.iter().filter_map(|run| period_of(run, window)).collect();
	Ok(periods.split_off(periods.len().saturating_sub(PERIODS)))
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
	use crate::db::Db;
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
		assert!(rows(&db) <= PERIODS as i64 + 1, "{} rows", rows(&db));
	}

	#[test]
	fn a_limit_the_plan_no_longer_has_goes_too() {
		let (_tmp, db) = db();
		let old = UsageLimit { scope: Some("Opus".into()), ..limit(50, T0 + WINDOW) };
		save(&db, &[old], T0);
		save(&db, &[limit(1, T0 + 7 * WINDOW)], T0 + 6 * WINDOW);
		assert_eq!(read(&db, Some("Opus")), []);
		assert_eq!(rows(&db), 1);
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
