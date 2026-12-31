//! What a handler gets to work with: `Look` for reading, `Change` for everything else.
use super::{
    jobs,
    live::{Told, Topic},
    people,
};
use crate::{
    fault::{Fault, must},
    runtime,
    seal::Seal,
    store::Store,
};
use rules::{Moment, Now};
use serde::de::DeserializeOwned;
use serde_json::Value;
use std::{cell::RefCell, ops::Deref, panic::Location};
use uuid::Uuid;
use worker::Env;

/// The household's data for those who may only look.
pub struct Look<'a> {
    store: &'a Store,
    /// The time of this request. There is no other clock.
    pub now: &'a Now,
}

impl<'a> Look<'a> {
    pub const fn new(store: &'a Store, now: &'a Now) -> Self {
        Self { store, now }
    }

    /// The time as the contract writes it.
    pub fn time(&self) -> Result<jiff::Timestamp, Fault> {
        timestamp(self.now.at)
    }

    /// The rows of one SELECT, each as one JSON text named `json` (`Store::rows`).
    #[track_caller]
    pub fn rows<T: DeserializeOwned>(&self, sql: &str, values: Value) -> Result<Vec<T>, Fault> {
        only_looks(sql)?;
        self.store.rows(sql, values)
    }

    /// The same rows, as the texts they come as.
    #[track_caller]
    pub fn texts(&self, sql: &str, values: Value) -> Result<Vec<String>, Fault> {
        only_looks(sql)?;
        self.store.texts(sql, values)
    }

    #[track_caller]
    pub fn one<T: DeserializeOwned>(&self, sql: &str, values: Value) -> Result<Option<T>, Fault> {
        Ok(self.rows(sql, values)?.pop())
    }
}

/// A SELECT changes nothing, as long as no other statement comes after it.
#[track_caller]
fn only_looks(sql: &str) -> Result<(), Fault> {
    if sql.trim_start().starts_with("SELECT ") && !sql.contains(';') {
        return Ok(());
    }
    Err(Fault::broken(Location::caller()))
}

/// A moment as the contract writes it.
pub fn timestamp(at: Moment) -> Result<jiff::Timestamp, Fault> {
    must(jiff::Timestamp::from_second(at.0).ok())
}

/// One change. All of it is stored, together with the recorded answer, or nothing is.
pub struct Change<'a> {
    look: Look<'a>,
    /// For settings, such as the key for addresses.
    pub env: &'a Env,
    effects: RefCell<Effects>,
}

/// What has to happen once the change is stored.
#[derive(Default)]
pub struct Effects {
    pub told: Vec<Told>,
    pub ended: Vec<Uuid>,
    pub jobs: bool,
    pub doors: bool,
}

impl Effects {
    pub fn add(&mut self, more: Self) {
        self.told.extend(more.told);
        self.ended.extend(more.ended);
        self.jobs |= more.jobs;
        self.doors |= more.doors;
    }
}

impl<'a> Deref for Change<'a> {
    type Target = Look<'a>;
    fn deref(&self) -> &Look<'a> {
        &self.look
    }
}

impl<'a> Change<'a> {
    pub fn new(store: &'a Store, env: &'a Env, now: &'a Now) -> Self {
        Self {
            look: Look::new(store, now),
            env,
            effects: RefCell::default(),
        }
    }

    pub fn into_effects(self) -> Effects {
        self.effects.into_inner()
    }

    /// One statement that writes.
    #[track_caller]
    pub fn run(&self, sql: &str, values: Value) -> Result<(), Fault> {
        self.look.store.run(sql, values)
    }

    /// One statement that writes and says what it wrote: `INSERT … RETURNING … AS json`.
    #[track_caller]
    pub fn returning<T: DeserializeOwned>(
        &self,
        sql: &str,
        values: Value,
    ) -> Result<Vec<T>, Fault> {
        self.look.store.rows(sql, values)
    }

    /// A new ID, with the second it was made in. For an order within a second there is `rowid`.
    pub fn new_id(&self) -> Result<Uuid, Fault> {
        let ms = must(u64::try_from(self.now.at.0 * 1000).ok())?;
        let random = runtime::random()?;
        Ok(uuid::Builder::from_unix_timestamp_millis(ms, &random).into_uuid())
    }

    /// Seals and opens this family's secrets for one purpose.
    pub fn seal(&self, purpose: &'static str) -> Result<Seal, Fault> {
        Seal::new(self.env, people::id(self.look.store)?, purpose)
    }

    /// Tells the open screens to fetch this again, once the change is stored.
    pub fn tell(&self, topic: Topic, child: Option<Uuid>) {
        self.hear(Told {
            topic,
            child,
            only: None,
        });
    }

    /// The same, but only those that belong to these credentials.
    pub fn tell_only(&self, topic: Topic, credentials: Vec<Uuid>) {
        self.hear(Told {
            topic,
            child: None,
            only: Some(credentials),
        });
    }

    fn hear(&self, told: Told) {
        let mut effects = self.effects.borrow_mut();
        if !effects.told.contains(&told) {
            effects.told.push(told);
        }
    }

    /// This credential opens nothing any more, so its live updates end too.
    pub fn ended(&self, credential: Uuid) {
        self.effects.borrow_mut().ended.push(credential);
    }

    /// Has a job done at this time, or moves it there if it was waiting for another.
    pub fn later(&self, kind: jobs::Kind, key: &str, due: Moment) -> Result<(), Fault> {
        self.effects.borrow_mut().jobs = true;
        jobs::put(self, kind, key, due)
    }

    /// The Directory has to hear about doors.
    pub fn doors_changed(&self) {
        self.effects.borrow_mut().doors = true;
    }
}
