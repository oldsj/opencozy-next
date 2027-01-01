//! What a household does by itself at a certain time. It has one alarm, set to the job that is due
//! next, and sleeps until then.
use super::{
    Household, backup, calendar, claude, commands, credentials, devices, ending, google, help,
    house, locks, push, restore, screen_time, sessions, thin, tvs, wakes,
    work::{Change, Look},
};
use crate::fault::Fault;
use rules::Moment;
use serde::{Deserialize, Serialize};
use serde_json::json;
use worker::ScheduledTime;

/// A day. Jobs of a household that was asleep for long are due at once.
const DAY_S: i64 = 24 * 60 * 60;
/// How long until a job that didn't work is tried again. It doubles each time, up to an hour.
const AGAIN_S: i64 = 30;
const AGAIN_AT_MOST_S: i64 = 60 * 60;
/// The most that one alarm does before it sets the next.
const AT_ONCE: usize = 100;

pub const STEPS: &[&str] = &["
    CREATE TABLE job (
        kind TEXT NOT NULL,
        key TEXT NOT NULL,
        due INTEGER NOT NULL,
        tries INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (kind, key)
    ) STRICT;
    CREATE INDEX job_due ON job (due);
    -- From the first day on, whoever makes the household. After that `backup.rs` says when.
    INSERT INTO job (kind, key, due) VALUES ('backup', '', unixepoch() + 86400);
"];

/// One line per kind of job. `key` says which one of its kind, such as the TV it is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Kind {
    Backup,
    CalendarOld,
    CleanUp,
    DeviceSilent,
    EndTvTime,
    EndingSoon,
    FetchCalendar,
    ForgetHelp,
    LeaveGoogle,
    SendDoors,
    SendPush,
    Thin,
    TimeUp,
    TvTimeLeft,
    WakeIpads,
    WatchHouse,
    WatchLock,
}

/// Does a job. One that changes something does it in `household.change`. One that asks the outside
/// world stores first that it will, because other calls run while it waits. It may well run twice:
/// the household can stop between the work and the note that it is done.
async fn run(household: &Household, kind: Kind, key: &str) -> Result<(), Fault> {
    match kind {
        Kind::Backup => backup::nightly(household).await,
        Kind::CalendarOld => {
            household.change(&household.now()?, |change| calendar::old(change, key))
        }
        Kind::CleanUp => household.change(&household.now()?, clean_up),
        Kind::DeviceSilent => {
            household.change(&household.now()?, |change| devices::silent(change, key))
        }
        Kind::EndTvTime => household.change(&household.now()?, tvs::settle),
        Kind::EndingSoon => household.change(&household.now()?, |change| ending::soon(change, key)),
        Kind::FetchCalendar => calendar::fetch(household, key).await,
        Kind::ForgetHelp => household.change(&household.now()?, help::clean),
        Kind::LeaveGoogle => google::leave(household, key).await,
        Kind::SendDoors => credentials::send_doors(household).await,
        Kind::SendPush => push::send(household, key).await,
        Kind::Thin => household.change(&household.now()?, thin::portion),
        Kind::TimeUp => household.change(&household.now()?, |change| wakes::time_up(change, key)),
        Kind::TvTimeLeft => {
            household.change(&household.now()?, |change| tvs::time_left(change, key))
        }
        Kind::WakeIpads => household.change(&household.now()?, |change| wakes::again(change, key)),
        Kind::WatchHouse => household.change(&household.now()?, house::watch),
        Kind::WatchLock => household.change(&household.now()?, |change| locks::watch(change, key)),
    }
}

#[derive(Deserialize)]
struct Job {
    kind: Kind,
    key: String,
    tries: u32,
}

pub fn put(change: &Change, kind: Kind, key: &str, due: Moment) -> Result<(), Fault> {
    change.run(
        "INSERT INTO job (kind, key, due) VALUES (?1->>'kind', ?1->>'key', ?1->>'due')
         ON CONFLICT DO UPDATE SET due = excluded.due, tries = 0",
        json!({"kind": kind, "key": key, "due": due.0}),
    )
}

/// Every job that is due. Each is put off before it runs, so one that crashes the household is tried
/// again later and doesn't hold up the others. An error means that no alarm may be set for the next one.
pub async fn run_due(household: &Household) -> Result<(), Fault> {
    if restore::stopped(household).await? {
        return Ok(());
    }
    let _ = backup::overdue(household); // it has logged why, and the jobs don't wait for it
    for _ in 0..AT_ONCE {
        let Some((job, again)) = take(household)? else {
            break;
        };
        household.storage().sync().await?; // or a crash would undo that it was put off
        if run(household, job.kind, &job.key).await.is_ok() {
            let _ = household.store.run(
                // Unless it has put itself off in the meantime.
                "DELETE FROM job WHERE kind = ?1->>'kind' AND key = ?1->>'key' AND due = ?1->>'due' AND tries > 0",
                json!({"kind": job.kind, "key": job.key, "due": again.0}),
            );
        }
        household.settle().await;
    }
    set_alarm(household).await
}

/// The next job that is due. Notifications come after the others and calendars last: while Apple or somebody's
/// server doesn't answer, each takes seconds, and the end of somebody's time mustn't wait for that.
fn take(household: &Household) -> Result<Option<(Job, Moment)>, Fault> {
    let now = household.now()?;
    let job: Option<Job> = Look::new(&household.store, &now).one(
        "SELECT json_object('kind', kind, 'key', key, 'tries', tries) AS json
         FROM job WHERE due <= ?1->>'now' ORDER BY kind = 'fetch_calendar', kind = 'send_push', due LIMIT 1",
        json!({"now": now.at.0}),
    )?;
    let Some(job) = job else {
        return Ok(None);
    };
    let wait = AGAIN_S.saturating_mul(2_i64.saturating_pow(job.tries));
    let again = now.at + wait.min(AGAIN_AT_MOST_S);
    household.store.run(
        "UPDATE job SET due = ?1->>'due', tries = tries + 1 WHERE kind = ?1->>'kind' AND key = ?1->>'key'",
        json!({"kind": job.kind, "key": job.key, "due": again.0}),
    )?;
    Ok(Some((job, again)))
}

pub async fn set_alarm(household: &Household) -> Result<(), Fault> {
    let next: Option<i64> = household.store.one(
        "SELECT CAST(due AS TEXT) AS json FROM job ORDER BY due LIMIT 1",
        json!({}),
    )?;
    if let Some(due) = next {
        let at = (due - household.shifted()?) * 1000;
        let at = ScheduledTime::new(js_sys::Date::new(&(at as f64).into()));
        household.storage().set_alarm(at).await?;
    }
    Ok(())
}

/// Makes sure that old rows go. For whoever stores something with an end.
pub fn clean_up_daily(change: &Change) -> Result<(), Fault> {
    let waiting: Option<bool> = change.one(
        "SELECT 'true' AS json FROM job WHERE kind = 'clean_up'",
        json!({}),
    )?;
    match waiting {
        Some(_) => Ok(()),
        None => change.later(Kind::CleanUp, "", change.now.at + DAY_S),
    }
}

/// Throws away what has ended. One line per area that has such rows.
fn clean_up(change: &Change) -> Result<(), Fault> {
    calendar::clean(change)?;
    claude::clean(change)?;
    commands::clean(change)?;
    credentials::clean(change)?;
    devices::clean(change)?;
    google::clean(change)?;
    help::clean(change)?;
    locks::clean(change)?;
    screen_time::clean(change)?;
    sessions::clean(change)?;
    tvs::clean(change)?;
    // By itself, so that a mistake in the one doesn't stop the other.
    change.later(Kind::Thin, "", change.now.at)?;
    change.later(Kind::CleanUp, "", change.now.at + DAY_S)
}
