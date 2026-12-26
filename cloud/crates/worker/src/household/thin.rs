//! Old history gets thinner by itself, every night: after 30 days a time is only a day, and after a year the
//! words go too. `docs/cloudflare-plan.md` promises it, under "Children's data".
//!
//! What is still open stays as it is, however old: a chore that waits for a parent, a reward that wasn't given
//! yet, time that is left. And nothing goes that keeps something from being paid, undone or refunded twice:
//! every entry, redemption, credit and learning award keeps its row.
//!
//! A time that has become a day is stored as noon in UTC, with `day_only`. So it stays that day when the
//! family moves to another time zone.
use super::{jobs::Kind, work::Change};
use crate::fault::Fault;
use jiff::{civil::Date, tz::TimeZone};
use rules::{
    Moment,
    day::{add_days, by_day, date_of, start_of},
};
use serde_json::{Value, json};
use std::collections::BTreeMap;
use uuid::Uuid;

/// How many days details are kept.
const DETAILS: i64 = 30;
/// And what is left of them, unless it is for good.
const REST: i64 = 365;
/// What a page shows where the title is gone.
pub const NO_TITLE: &str = "Something from over a year ago";
/// The most rows that one statement takes in one go. Requests wait meanwhile.
const AT_ONCE: usize = 500;
/// Until the next go, if that wasn't all.
const PAUSE_S: i64 = 5;

pub const STEPS: &[&str] = &["
    -- What is left of a child's iPad and TV time after 30 days.
    CREATE TABLE screen_day (
        child TEXT NOT NULL REFERENCES child (id),
        screen TEXT NOT NULL CHECK (screen IN ('ipad', 'tv')),
        day TEXT NOT NULL,
        seconds INTEGER NOT NULL CHECK (seconds > 0),
        PRIMARY KEY (child, screen, day)
    ) STRICT;
"];

/// The job: one portion of what is old, and soon the next one if there is more. What refers to a row goes
/// before it, and a row that something still refers to stays until the next time.
pub fn portion(change: &Change) -> Result<(), Fault> {
    let today = change.now.today();
    let (details, rest) = (add_days(today, -DETAILS), add_days(today, -REST));
    let mut old = Old {
        change,
        // The family's first day that stays, and its first moment.
        before: json!({
            "details_day": details, "details": start_of(details, &change.now.zone).0,
            "rest_day": rest, "rest": noon(rest).0,
            "limit": AT_ONCE,
        }),
        more: false,
    };

    // What was done each day. Then only whether it was: the occurrence's state.
    old.gone("DELETE FROM finish WHERE rowid IN (SELECT rowid FROM finish WHERE decided < ?1->>'details' LIMIT ?1->>'limit')")?;
    // A chore with a date can be done until somebody does it. So its one day stays for as long as the chore is
    // there: without it the chore would be open again, and paid again.
    old.gone(
        "UPDATE occurrence SET ticked = '[]', reason = NULL WHERE rowid IN (SELECT rowid FROM occurrence
            WHERE day < ?1->>'details_day' AND state <> 'waiting' AND (ticked <> '[]' OR reason IS NOT NULL)
                AND NOT EXISTS (SELECT 1 FROM task WHERE task.id = occurrence.task AND task.date = occurrence.day AND task.archived IS NULL)
            LIMIT ?1->>'limit')",
    )?;
    old.gone(
        "DELETE FROM occurrence WHERE rowid IN (SELECT rowid FROM occurrence
            WHERE day < ?1->>'rest_day' AND state <> 'waiting'
                AND id NOT IN (SELECT occurrence FROM finish)
                AND NOT EXISTS (SELECT 1 FROM task WHERE task.id = occurrence.task AND task.date = occurrence.day AND task.archived IS NULL)
            LIMIT ?1->>'limit')",
    )?;

    // Time on iPads and TVs. Then only how much it was on each day, and of the parents' own nothing.
    old.gone("DELETE FROM lock_event WHERE rowid IN (SELECT rowid FROM lock_event WHERE at < ?1->>'details' LIMIT ?1->>'limit')")?;
    old.gone("DELETE FROM tv_opening WHERE rowid IN (SELECT rowid FROM tv_opening WHERE at < ?1->>'details' LIMIT ?1->>'limit')")?;
    old.on_screen(
        "ipad",
        "SELECT json_array(rowid, child, starts, ends) AS json FROM unlock
         WHERE ends < ?1->>'details' LIMIT ?1->>'limit'",
        "DELETE FROM unlock WHERE rowid IN (SELECT value FROM json_each(?1))",
    )?;
    old.on_screen(
        "tv",
        "SELECT json_array(rowid, child, started, ended) AS json FROM tv_session
         WHERE ended < ?1->>'details' AND id NOT IN (SELECT session FROM tv_opening WHERE session IS NOT NULL)
         LIMIT ?1->>'limit'",
        "DELETE FROM tv_session WHERE rowid IN (SELECT value FROM json_each(?1))",
    )?;
    old.gone("DELETE FROM screen_day WHERE rowid IN (SELECT rowid FROM screen_day WHERE day < ?1->>'rest_day' LIMIT ?1->>'limit')")?;

    // Points and banked time. A credit is over once nothing is left and no window is there that may put some
    // back. Only then what it came from is over: the reward, or the child's question.
    old.days(
        "SELECT json_array(rowid, at) AS json FROM entry WHERE NOT day_only AND at < ?1->>'details' LIMIT ?1->>'limit'",
        "UPDATE entry SET day_only = 1, at = days.value->>1
         FROM json_each(?1) AS days WHERE entry.rowid = days.value->>0",
    )?;
    old.days(
        "SELECT json_array(rowid, created) AS json FROM credit
         WHERE NOT day_only AND created < ?1->>'details' AND (closed OR used = seconds)
            AND id NOT IN (SELECT credit FROM unlock)
         LIMIT ?1->>'limit'",
        "UPDATE credit SET day_only = 1, created = days.value->>1
         FROM json_each(?1) AS days WHERE credit.rowid = days.value->>0",
    )?;
    old.days(
        "SELECT json_array(rowid, at, fulfilled, cancelled) AS json FROM redemption
         WHERE NOT day_only AND status IN ('fulfilled', 'rejected', 'cancelled')
            AND max(at, coalesce(fulfilled, at), coalesce(cancelled, at)) < ?1->>'details'
            AND NOT EXISTS (SELECT 1 FROM credit WHERE credit.redemption = redemption.id AND NOT credit.day_only)
         LIMIT ?1->>'limit'",
        "UPDATE redemption SET day_only = 1, at = days.value->>1, fulfilled = days.value->>2, cancelled = days.value->>3
         FROM json_each(?1) AS days WHERE redemption.rowid = days.value->>0",
    )?;
    old.gone(
        "DELETE FROM time_request WHERE rowid IN (SELECT rowid FROM time_request
            WHERE answered < ?1->>'details'
                AND NOT EXISTS (SELECT 1 FROM credit WHERE credit.id = time_request.credit AND NOT credit.day_only)
            LIMIT ?1->>'limit')",
    )?;
    old.gone(
        "UPDATE learning_award SET account = '' WHERE rowid IN (SELECT rowid FROM learning_award
            WHERE day < ?1->>'details_day' AND account <> '' LIMIT ?1->>'limit')",
    )?;

    // The words, only of what has become a day.
    old.gone(
        "UPDATE entry SET title = '', reason = NULL WHERE rowid IN (SELECT rowid FROM entry
            WHERE day_only AND at < ?1->>'rest' AND (title <> '' OR reason IS NOT NULL) LIMIT ?1->>'limit')",
    )?;
    old.gone(
        "UPDATE redemption SET title = '' WHERE rowid IN (SELECT rowid FROM redemption
            WHERE day_only AND max(at, coalesce(fulfilled, at), coalesce(cancelled, at)) < ?1->>'rest' AND title <> ''
            LIMIT ?1->>'limit')",
    )?;
    old.gone(
        "UPDATE learning_award SET activity = '' WHERE rowid IN (SELECT rowid FROM learning_award
            WHERE day < ?1->>'rest_day' AND activity <> '' LIMIT ?1->>'limit')",
    )?;

    if old.more {
        change.later(Kind::Thin, "", change.now.at + PAUSE_S)?;
    }
    Ok(())
}

/// A day as `day_only` rows store it.
fn noon(day: Date) -> Moment {
    start_of(day, &TimeZone::UTC) + 12 * 60 * 60
}

struct Old<'a> {
    change: &'a Change<'a>,
    /// Whatever is before this is old. For the statements.
    before: Value,
    /// Whether one of them found as much as it may take.
    more: bool,
}

impl Old<'_> {
    /// Throws away rows, or details in them. None is found twice.
    #[track_caller]
    fn gone(&mut self, sql: &str) -> Result<(), Fault> {
        let sql = format!("{sql} RETURNING 'true' AS json");
        let rows: Vec<bool> = self.change.returning(&sql, self.before.clone())?;
        self.more |= rows.len() == AT_ONCE;
        Ok(())
    }

    /// Makes days of times. `find` gives each row's number and its times, and `store` takes them back.
    #[track_caller]
    fn days(&mut self, find: &str, store: &str) -> Result<(), Fault> {
        let mut rows: Vec<Vec<Option<i64>>> = self.change.rows(find, self.before.clone())?;
        self.more |= rows.len() == AT_ONCE;
        for at in rows.iter_mut().flat_map(|row| row.iter_mut().skip(1)) {
            *at = at.map(|at| noon(date_of(Moment(at), &self.change.now.zone)).0);
        }
        self.change.run(store, json!(rows))
    }

    /// Adds time on a screen to its days and throws the rows away. Both are one change, so none counts twice.
    /// `find` gives each row's number, the child, and from when until when.
    #[track_caller]
    fn on_screen(&mut self, screen: &str, find: &str, gone: &str) -> Result<(), Fault> {
        type Row = (i64, Option<Uuid>, i64, i64);
        let rows: Vec<Row> = self.change.rows(find, self.before.clone())?;
        self.more |= rows.len() == AT_ONCE;
        let mut days = BTreeMap::<(Uuid, Date), i64>::new();
        for (_, child, from, to) in &rows {
            let Some(child) = child else { continue };
            for (day, seconds) in by_day(Moment(*from), Moment(*to), &self.change.now.zone) {
                *days.entry((*child, day)).or_default() += seconds;
            }
        }
        let days: Vec<_> = days.into_iter().collect();
        self.change.run(
            "INSERT INTO screen_day (child, screen, day, seconds)
             SELECT value->0->>0, ?1->>'screen', value->0->>1, value->>1 FROM json_each(?1->'days') WHERE true
             ON CONFLICT DO UPDATE SET seconds = seconds + excluded.seconds",
            json!({"screen": screen, "days": days}),
        )?;
        let numbers: Vec<_> = rows.iter().map(|(number, ..)| number).collect();
        self.change.run(gone, json!(numbers))
    }
}
