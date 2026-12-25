//! Notifications: to parents, when something needs them, and silent ones that wake a child's device.
//! Whoever has news calls `parents` or `device` in the middle of a change. That only writes a job,
//! so it is stored together with the change, and nobody waits for Apple.
use super::{jobs::Kind, work::Change};
use crate::fault::Fault;
use serde::Serialize;
use uuid::Uuid;

/// What parents hear about. It has no names: Apple can read a notification. The same one twice
/// in a row is one notification, so give the ID of what it is about.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
#[allow(
    dead_code,
    reason = "the areas that tell parents something come one by one"
)]
pub enum What {
    /// This item came into the inbox. `inbox.rs` says when it has left.
    Asked(Uuid),
    /// This item needs no parent any more: its notification goes away, silently.
    Answered(Uuid),
    /// This child's device hasn't been heard from for days.
    DeviceSilent(Uuid),
    /// The house stopped asking who may watch, and asks again.
    HouseSilent,
    HouseBack,
    /// This wall screen turned up on another network.
    WallMoved(Uuid),
    BackupFailed,
}

/// Tells every parent's phone.
pub fn parents(change: &Change, what: What) -> Result<(), Fault> {
    let key = serde_json::to_string(&what)?;
    change.later(Kind::TellParents, &key, change.now.at)
}

/// Wakes this child's device, so that it asks what has changed. It shows nothing. `device` is the
/// ID of its credential.
#[allow(dead_code, reason = "the devices' own area calls it")]
pub fn device(change: &Change, device: Uuid) -> Result<(), Fault> {
    change.later(Kind::WakeDevice, &device.to_string(), change.now.at)
}
