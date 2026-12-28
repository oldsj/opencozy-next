//! Whether a child's device really is locked, as it says itself (`reportDeviceLock`). A parent sees it, and hears
//! of it when nothing on the device is locked, or when it stayed open after its time was over.
use super::{
    credentials::Caller,
    jobs::{self, Kind},
    live::Topic,
    push::{self, What},
    screen_time,
    work::{Change, Look, timestamp},
};
use crate::{
    answer::{Answer, nothing},
    fault::{Fault, refuse},
};
use api::types::{
    DeviceLock, DeviceLockLate, DeviceLockReport, DeviceLockReportState as Said, DeviceLockState,
};
use rules::Moment;
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

/// Setting up a device takes a few minutes, in which nothing is locked yet.
const GRACE_S: i64 = 10 * 60;
/// After its time is over, a device is asked whether it has locked.
const ASK_S: [i64; 3] = [60, 5 * 60, 30 * 60];
/// "One more minute" is open without time too, and clocks differ a little.
const SLACK_S: i64 = 2 * 60;
/// The same news again, because the answer to it was lost.
const SAME_S: i64 = 60;
const LATE_SHOWN_S: i64 = 7 * 24 * 60 * 60;

pub const STEPS: &[&str] = &["
    -- What a child's device said last.
    CREATE TABLE device_lock (
        device TEXT PRIMARY KEY REFERENCES credential (id) ON DELETE CASCADE,
        state TEXT NOT NULL CHECK (state IN ('locked', 'open', 'no_permission', 'needs_apps')),
        since INTEGER NOT NULL,
        until INTEGER, -- when it locks by itself
        by_parent INTEGER NOT NULL CHECK (by_parent IN (0, 1)),
        told INTEGER NOT NULL DEFAULT 0 CHECK (told IN (0, 1)), -- parents were told that nothing is locked
        over INTEGER, -- the last time it locked too late: when the time was over
        locked INTEGER, -- and when it locked
        CHECK ((state = 'open') = (until IS NOT NULL)),
        CHECK ((over IS NULL) = (locked IS NULL))
    ) STRICT;
"];

#[derive(Deserialize)]
struct Lock {
    state: Said,
    since: i64,
    until: Option<i64>,
    by_parent: bool,
    told: bool,
    over: Option<i64>,
    locked: Option<i64>,
}

impl Lock {
    const fn holds(&self) -> bool {
        matches!(self.state, Said::Locked | Said::Open)
    }

    /// When there is something to do next: `true` once it is time for it.
    fn next(&self, now: Moment) -> Option<(bool, Moment)> {
        if !self.holds() {
            let due = Moment(self.since) + GRACE_S;
            return (!self.told).then_some((due <= now, due));
        }
        let over = Moment(self.until?);
        let later = ASK_S
            .into_iter()
            .map(|wait| over + wait)
            .find(|at| *at > now);
        Some((over + ASK_S[0] <= now, later.unwrap_or(now)))
    }
}

fn said(look: &Look, device: Uuid) -> Result<Option<Lock>, Fault> {
    look.one(
        "SELECT json_object('state', state, 'since', since, 'until', until, 'over', over, 'locked', locked,
            'by_parent', json(iif(by_parent, 'true', 'false')), 'told', json(iif(told, 'true', 'false'))) AS json
         FROM device_lock WHERE device = ?1->>'device'",
        json!({"device": device}),
    )
}

/// A device says how it is.
pub fn heard(change: &Change, caller: &Caller, body: &DeviceLockReport) -> Result<Answer, Fault> {
    let now = change.now.at;
    if (body.state == Said::Open) != body.open_seconds.is_some() {
        let words = "Say for how long it is open, if it is.";
        return refuse(400, "invalid_request", words);
    }
    let late = body.late.as_ref().map(|late| {
        let ago = |seconds: i64| now.0 - seconds;
        (ago(late.over_seconds_ago), ago(late.locked_seconds_ago))
    });
    let late = late.filter(|(over, locked)| over < locked);
    let before = said(change, caller.id)?.and_then(|lock| lock.over);
    change.run(
        "INSERT INTO device_lock (device, state, since, until, by_parent, over, locked)
         VALUES (?1->>'device', ?1->>'state', ?1->>'now', ?1->>'until', ?1->>'by_parent', ?1->>'over', ?1->>'locked')
         ON CONFLICT DO UPDATE SET since = iif(state = excluded.state, since, excluded.since),
            told = iif(excluded.state IN ('locked', 'open'), 0, told),
            state = excluded.state, until = excluded.until, by_parent = excluded.by_parent,
            over = coalesce(excluded.over, over), locked = coalesce(excluded.locked, locked)",
        json!({
            "device": caller.id, "state": body.state, "now": now.0,
            "until": body.open_seconds.map(|seconds| now.0 + seconds),
            "by_parent": i64::from(body.by_parent == Some(true)),
            "over": late.map(|(over, _)| over), "locked": late.map(|(_, locked)| locked),
        }),
    )?;
    if let Some((over, _)) = late {
        jobs::clean_up_daily(change)?;
        if before.is_none_or(|before| (before - over).abs() > SAME_S) {
            push::parents(change, What::LockedLate(caller.id))?;
        }
    }
    if let Some(lock) = said(change, caller.id)?
        && let Some((_, due)) = lock.next(now)
    {
        change.later(Kind::WatchLock, &caller.id.to_string(), due)?;
    }
    change.tell(Topic::Credentials, None);
    nothing()
}

/// The job: tells parents that nothing is locked, or asks a device whose time is over whether it has locked.
/// That wakes the app, which locks if nothing else has.
pub fn watch(change: &Change, key: &str) -> Result<(), Fault> {
    let Ok(device) = key.parse() else {
        return Ok(());
    };
    let now = change.now.at;
    let Some(lock) = said(change, device)? else {
        return Ok(()); // it was removed
    };
    let Some((is_due, next)) = lock.next(now) else {
        return Ok(());
    };
    if is_due && lock.holds() {
        push::device(change, device)?;
    } else if is_due {
        push::parents(change, What::NotLocked(device))?;
        change.run(
            "UPDATE device_lock SET told = 1 WHERE device = ?1->>'device'",
            json!({"device": device}),
        )?;
    }
    if next > now {
        change.later(Kind::WatchLock, key, next)?;
    }
    Ok(())
}

/// What a parent sees of it. `child`: whose device it is.
pub fn shown(look: &Look, device: Uuid, child: Uuid) -> Result<Option<DeviceLock>, Fault> {
    let Some(lock) = said(look, device)? else {
        return Ok(None);
    };
    let now = look.now.at;
    let state = match (lock.state, lock.until.map(Moment)) {
        (Said::NoPermission, _) => DeviceLockState::NoPermission,
        (Said::NeedsApps, _) => DeviceLockState::NeedsApps,
        (Said::Open, Some(until)) if until <= now => DeviceLockState::Unheard,
        (Said::Open, _) if lock.by_parent => DeviceLockState::OpenByParent,
        (Said::Open, Some(until)) => {
            let allowed = screen_time::open_until(look, child)?;
            if allowed.is_some_and(|allowed| until <= allowed + SLACK_S) || until <= now + SLACK_S {
                DeviceLockState::Open
            } else {
                DeviceLockState::OpenWithoutTime
            }
        }
        _ => DeviceLockState::Locked,
    };
    let late = lock.over.zip(lock.locked);
    let late = late.filter(|(_, locked)| *locked > now.0 - LATE_SHOWN_S);
    Ok(Some(DeviceLock {
        late: late
            .map(|(over, locked)| {
                Ok::<_, Fault>(DeviceLockLate {
                    locked_at: timestamp(Moment(locked))?,
                    over_at: timestamp(Moment(over))?,
                })
            })
            .transpose()?,
        since: timestamp(Moment(lock.since))?,
        state,
        until: lock
            .until
            .map(|until| timestamp(Moment(until)))
            .transpose()?,
    }))
}

/// Part of the daily cleanup.
pub fn clean(change: &Change) -> Result<(), Fault> {
    change.run(
        "UPDATE device_lock SET over = NULL, locked = NULL WHERE locked < ?1->>'before'",
        json!({"before": change.now.at.0 - LATE_SHOWN_S}),
    )
}
