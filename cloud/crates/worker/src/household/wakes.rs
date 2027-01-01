//! Tells a child's iPads that iPad time is over, for when nothing on them has locked by itself.
//!
//! While time that a parent ended still runs on an iPad, it is woken again and again. Apple may drop a silent
//! notification, or hold it back, and the first one is all that `screen_time.rs` sends. iOS never gives one to an app
//! that somebody swiped away, so most are followed by one that is shown: for that, iOS starts the app's extension,
//! which locks. Time that runs out is told once, a moment after its end.
use super::{
    devices,
    jobs::Kind,
    push::{self, ForChild, What},
    screen_time,
    work::{Change, Look},
};
use crate::fault::Fault;
use rules::Moment;
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

/// After 15 seconds, after a minute, and then every five minutes until the time would have ended anyway.
const FIRST_S: i64 = 15;
const SECOND_S: i64 = 60;
const EVERY_S: i64 = 5 * 60;
/// The one that is shown comes this long after the silent one. Apple keeps only one for an iPad that is offline,
/// mostly the last, and the silent one doesn't reach every iPad.
const SHOWN_AFTER_S: i64 = 30;
/// By then an iPad has locked by itself, if nothing went wrong.
const TIME_UP_S: i64 = 5;

/// The key of the job.
#[derive(Serialize, Deserialize)]
struct Wakes {
    child: Uuid,
    since: i64,
}

/// A parent has just ended time. If an iPad is still open for it, it is woken from now on.
pub fn begin(change: &Change, child: Uuid) -> Result<(), Fault> {
    // The newest one is enough.
    change.run(
        "DELETE FROM job WHERE kind = ?1->>'kind' AND key->>'child' = ?1->>'child'",
        json!({"kind": Kind::WakeIpads, "child": child}),
    )?;
    let since = change.now.at;
    next(
        change,
        &Wakes {
            child,
            since: since.0,
        },
        since + FIRST_S,
    )
}

/// The job.
pub fn again(change: &Change, key: &str) -> Result<(), Fault> {
    let wakes: Wakes = serde_json::from_str(key)?;
    let open = open(change, wakes.child)?;
    if open.is_empty() {
        return Ok(());
    }
    let (now, second) = (change.now.at, Moment(wakes.since) + SECOND_S);
    for ipad in open {
        push::device(change, ipad)?;
        if now >= second {
            let still = What::Child(wakes.child, ForChild::StillOver(wakes.since));
            push::phone(change, ipad, still, now + SHOWN_AFTER_S)?;
        }
    }
    let due = if now < second { second } else { now + EVERY_S };
    next(change, &wakes, due)
}

fn next(change: &Change, wakes: &Wakes, due: Moment) -> Result<(), Fault> {
    match screen_time::ending(change, wakes.child)? {
        Some(until) if due < until => {
            change.later(Kind::WakeIpads, &serde_json::to_string(wakes)?, due)
        }
        _ => Ok(()),
    }
}

/// The child's iPads that haven't locked yet: those that were told a later end than when the first of the
/// time that is ending begins.
pub fn open(look: &Look, child: Uuid) -> Result<Vec<Uuid>, Fault> {
    if screen_time::ending(look, child)?.is_none() {
        return Ok(Vec::new());
    }
    let open: Vec<Uuid> = look.rows(
        "SELECT json_quote(device) AS json FROM told
         WHERE child = ?1->>'child' AND until > max(?1->>'now', (SELECT min(starts) FROM unlock
            WHERE child = ?1->>'child' AND ending IS NOT NULL AND ends > ?1->>'now'))",
        json!({"child": child, "now": look.now.at.0}),
    )?;
    let mut ipads = devices::of_child(look, child)?;
    ipads.retain(|ipad| open.contains(ipad));
    Ok(ipads)
}

/// The key of the job for the end of time.
#[derive(Serialize, Deserialize)]
struct End {
    child: Uuid,
    at: i64,
}

/// The child's iPad time is over then, as of now. It replaces an end that hasn't come yet. One that has come is
/// still told, unless there is time again by then.
pub fn at_end(change: &Change, child: Uuid, end: Option<Moment>) -> Result<(), Fault> {
    change.run(
        "DELETE FROM job WHERE kind = ?1->>'kind' AND key->>'child' = ?1->>'child' AND key->>'at' > ?1->>'now'",
        json!({"kind": Kind::TimeUp, "child": child, "now": change.now.at.0}),
    )?;
    let Some(end) = end else {
        return Ok(());
    };
    let key = serde_json::to_string(&End { child, at: end.0 })?;
    change.later(Kind::TimeUp, &key, end + TIME_UP_S)
}

/// The job: that end has come.
pub fn time_up(change: &Change, key: &str) -> Result<(), Fault> {
    let End { child, at } = serde_json::from_str(key)?;
    push::child_at(change, child, ForChild::TimeUp, Moment(at))?;
    // Behind it there may be time that a parent ended and that an iPad hasn't heard of.
    match screen_time::over_next(change, child)? {
        next @ Some(_) => at_end(change, child, next),
        None => Ok(()),
    }
}
