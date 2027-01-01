//! An object's own SQLite database: its tables, and exact values in and out.
use crate::{
    fault::{Fault, refuse},
    runtime,
};
use serde::de::DeserializeOwned;
use serde_json::{Value, json};
use std::{cell::Cell, panic::Location};
use worker::{State, Storage};

/// A part of the code with tables of its own: its name, and the steps that made them what they are.
/// A step that has run somewhere never changes; the next one is added behind it.
pub type Area = (&'static str, &'static [&'static str]);

pub struct Store {
    storage: Storage,
    ready: bool,
    /// Without any tables: never filled, or erased.
    empty: Cell<bool>,
    /// Since this copy of the code runs. Whatever has waited that long finds out here.
    erased: Cell<bool>,
    read: Cell<u64>,
}

impl Store {
    /// Brings the tables up to date. If that fails, every use of the store is refused.
    pub fn open(state: &State, areas: &[Area]) -> Self {
        let mut store = Self::new(state);
        store.ready = store.migrate(areas).is_ok();
        store
    }

    /// The same, but an empty one stays empty until somebody calls `migrate`. Cloudflare forgets an object
    /// without anything stored, and asking it something mustn't bring it back.
    pub fn open_filled(state: &State, areas: &[Area]) -> Self {
        let mut store = Self::new(state);
        // `step` is made before all the others. With the limit the search ends there and doesn't read them all.
        let there: Result<Option<bool>, Fault> = store.one(
            "SELECT 'true' AS json FROM sqlite_schema WHERE name = 'step' LIMIT 1",
            json!({}),
        );
        match there {
            Ok(None) => store.empty.set(true),
            there => store.ready = there.and_then(|_| store.migrate(areas)).is_ok(),
        }
        store
    }

    fn new(state: &State) -> Self {
        Self {
            storage: state.storage(),
            ready: true,
            empty: Cell::new(false),
            erased: Cell::new(false),
            read: Cell::new(0),
        }
    }

    /// How many rows this copy of the object has read so far, as Cloudflare counts them for its daily limit.
    pub const fn rows_read(&self) -> u64 {
        self.read.get()
    }

    pub const fn is_empty(&self) -> bool {
        self.empty.get()
    }

    /// Deletes everything that is stored here, all of it or nothing. Whatever still runs finds no tables.
    pub async fn erase(&self) -> Result<(), Fault> {
        self.erased.set(true);
        self.storage.delete_all().await?;
        self.empty.set(true);
        Ok(())
    }

    /// Runs one statement. The values go in as one JSON object, and SQL reads them by name:
    /// `?1->>'email'`. Each row comes out as one JSON text: `SELECT json_object('cents', cents) AS json`.
    /// Both ways a whole number stays exact. A number on its own passes through floating point,
    /// which changes it above 2^53 without a word.
    #[track_caller]
    pub fn rows<T: DeserializeOwned>(&self, sql: &str, values: Value) -> Result<Vec<T>, Fault> {
        if !self.ready {
            return refuse(500, "database_not_ready", "Something went wrong.");
        }
        let at = Location::caller(); // the log names the statement's own place
        let rows = self.read(sql, &values).map_err(|_| Fault::broken(at))?;
        let value = |row: &String| serde_json::from_str(row).map_err(|_| Fault::broken(at));
        rows.iter().map(value).collect()
    }

    /// The same rows, as the texts they come as.
    #[track_caller]
    pub fn texts(&self, sql: &str, values: Value) -> Result<Vec<String>, Fault> {
        if !self.ready {
            return refuse(500, "database_not_ready", "Something went wrong.");
        }
        let at = Location::caller();
        self.read(sql, &values).map_err(|_| Fault::broken(at))
    }

    #[track_caller]
    pub fn one<T: DeserializeOwned>(&self, sql: &str, values: Value) -> Result<Option<T>, Fault> {
        Ok(self.rows(sql, values)?.pop())
    }

    /// For a statement that gives nothing back.
    #[track_caller]
    pub fn run(&self, sql: &str, values: Value) -> Result<(), Fault> {
        self.rows::<Value>(sql, values).map(|_| ())
    }

    fn read(&self, sql: &str, values: &Value) -> worker::Result<Vec<String>> {
        #[derive(serde::Deserialize)]
        struct Row {
            json: String,
        }
        // SQLite refuses values that a statement doesn't use.
        let values = sql.contains("?1").then(|| vec![values.to_string().into()]);
        let cursor = self.storage.sql().exec(sql, values)?;
        let rows = cursor.to_array::<Row>()?;
        self.read.set(self.read.get() + cursor.rows_read() as u64);
        Ok(rows.into_iter().map(|row| row.json).collect())
    }

    /// Everything `work` writes, or, when it returns a fault, nothing of it.
    #[track_caller]
    pub fn together<T>(&self, work: impl FnOnce() -> Result<T, Fault>) -> Result<T, Fault> {
        let (mut work, mut result) = (Some(work), Err(Fault::Broken));
        let done = runtime::transaction(&self.storage, || {
            if let Some(work) = work.take() {
                result = work();
            }
            result.as_ref().map(|_| ()).map_err(|_| "undo".into())
        });
        match (result, done) {
            (Ok(_), Err(error)) => Err(error.into()),
            (result, _) => result,
        }
    }

    /// Runs the steps that this database hasn't had, all of them or none. Never in one that was erased.
    pub fn migrate(&self, areas: &[Area]) -> Result<(), Fault> {
        if self.erased.get() {
            return was_erased();
        }
        self.together(|| {
            self.run(
                "CREATE TABLE IF NOT EXISTS step (area TEXT NOT NULL, number INTEGER NOT NULL, PRIMARY KEY (area, number)) STRICT",
                json!({}),
            )?;
            for (area, steps) in areas {
                // They are numbered from 0 without a gap. The last one is one row to read, each time an object wakes up.
                let done: Option<usize> = self.one(
                    "SELECT CAST(number + 1 AS TEXT) AS json FROM step WHERE area = ?1->>'area' ORDER BY number DESC LIMIT 1",
                    json!({"area": area}),
                )?;
                for (number, step) in steps.iter().enumerate().skip(done.unwrap_or(0)) {
                    self.run(step, json!({}))?;
                    self.run(
                        "INSERT INTO step (area, number) VALUES (?1->>'area', ?1->>'number')",
                        json!({"area": area, "number": number}),
                    )?;
                }
            }
            Ok(())
        })?;
        self.empty.set(false);
        Ok(())
    }
}

pub fn was_erased<T>() -> Result<T, Fault> {
    refuse(409, "erased", "This object was erased. Take a new one.")
}
