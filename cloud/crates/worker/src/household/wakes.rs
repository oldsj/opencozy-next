//! Wakes a child's iPads again and again while time that a parent ended still runs on one of them. Apple
//! may drop a silent notification, or hold it back, and the first one is all that `screen_time.rs` sends.
use super::{devices, jobs::Kind, push, screen_time, work::Change};
use crate::fault::Fault;
use rules::Moment;
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

/// After 15 seconds, after a minute, and then every five minutes until the time would have ended anyway.
const FIRST_S: i64 = 15;
const SECOND_S: i64 = 60;
const EVERY_S: i64 = 5 * 60;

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
    for ipad in open {
        push::device(change, ipad)?;
    }
    let (now, second) = (change.now.at, Moment(wakes.since) + SECOND_S);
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
fn open(change: &Change, child: Uuid) -> Result<Vec<Uuid>, Fault> {
    if screen_time::ending(change, child)?.is_none() {
        return Ok(Vec::new());
    }
    let open: Vec<Uuid> = change.rows(
        "SELECT json_quote(device) AS json FROM told
         WHERE child = ?1->>'child' AND until > max(?1->>'now', (SELECT min(starts) FROM unlock
            WHERE child = ?1->>'child' AND ending IS NOT NULL AND ends > ?1->>'now'))",
        json!({"child": child, "now": change.now.at.0}),
    )?;
    let mut ipads = devices::of_child(change, child)?;
    ipads.retain(|ipad| open.contains(ipad));
    Ok(ipads)
}
