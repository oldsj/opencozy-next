//! OpenCozy's rules for points and time, as plain functions. There is no Cloudflare in here, no
//! storage and no clock: the state and the time go in, and the new state or a refusal comes out.
//!
//! What the caller does:
//!
//! - **Load, change, store.** Load the state a function takes, call it, then store all of that state
//!   in one transaction. After a refusal store nothing: the state may be half changed.
//! - **One change at a time** in a household. A Durable Object gives that.
//! - **Find things first.** The caller has checked who is asking, and that the child, chore, reward or
//!   TV is theirs and not archived. Only an archived child's rewards can still be given or canceled.
//! - **Make the IDs.** Every new row gets its ID from the caller, and a request sent again brings the
//!   same ones. Answer it from the recorded answer. If it gets here anyway, points and gifts that
//!   were already given are refused, but starting time again starts more time.
//! - **Keep the words.** Names, who did it and why are stored beside what comes out. They decide
//!   nothing, so they aren't in here.

pub mod bank;
pub mod chores;
pub mod day;
pub mod ics;
mod ics_zones;
pub mod ipad;
pub mod points;
mod refusal;
mod repeats;
pub mod rewards;
pub mod tv;

pub use day::{Moment, Now};
pub use refusal::Refusal;

/// The most one answer to the house allows. The house asks every few seconds, so when it loses the
/// server, TVs and games close within this.
pub const HOUSE_SECONDS: i64 = 300;

/// Asking a parent again reminds them, at most this often.
pub const REMIND_AFTER: i64 = 2 * 60;

/// Whose doing a change is. An assistant acting for a parent is the parent; every other caller
/// counts as the child.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum By {
    Child,
    Parent,
}

/// What asking a parent did.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Asked {
    /// A new question: tell the parents.
    New,
    /// It was waiting for a while: tell them again.
    Reminded,
    /// It is waiting, and they were told a moment ago.
    Waiting,
    /// Nothing to ask: the TV is on.
    On,
}
