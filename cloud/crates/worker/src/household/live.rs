//! Live updates: what the open screens hear when something changed. A message names what to fetch
//! again and never says what it is now.
use uuid::Uuid;
use worker::State;

/// The topics of `openLive` in the contract.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Topic {
    Household,
    Children,
    Credentials,
    Today,
}

/// Nobody listens yet: `openLive` isn't written. Whoever writes it sends these to the sockets that
/// `state` keeps while the household sleeps.
pub const fn tell(_state: &State, _told: &[(Topic, Option<Uuid>)]) {}
