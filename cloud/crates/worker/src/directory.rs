//! Which household a caller belongs to. One small object for everybody, so it knows as little as it
//! can: hashes, random IDs, and whether a household has moved in. No names, no addresses.
use crate::{
    fault::{Fault, must},
    objects,
    runtime::now_ms,
    store::{Area, Store},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;
use worker::{
    DurableObject, Env, Request, Response, Result as WorkerResult, State, durable_object,
};

const AREAS: &[Area] = &[(
    "directory",
    &["
    CREATE TABLE household (
        id TEXT PRIMARY KEY,
        -- The object that has its data now. A restored backup goes into a new one, and then this changes.
        store TEXT NOT NULL UNIQUE,
        started INTEGER NOT NULL CHECK (started IN (0, 1)),
        -- The last change of its doors that arrived. `store` counts them, so a new one starts at 0.
        doors INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE TABLE door (
        key TEXT PRIMARY KEY,
        household TEXT NOT NULL REFERENCES household (id),
        until INTEGER -- seconds since 1970; without one, until it is closed
    ) STRICT;
    CREATE TABLE used (token TEXT PRIMARY KEY, until INTEGER NOT NULL) STRICT;
    "],
)];

#[derive(Serialize, Deserialize)]
pub enum Call {
    /// Where does this door lead?
    Find(String),
    /// Somebody came from Access with this token, which counts once. Where does their address lead?
    Enter {
        token: String,
        until: i64,
        address: String,
    },
    /// Doors that a household opened or closed. Sending them again changes nothing.
    Doors { household: Uuid, doors: Vec<Door> },
    #[cfg(feature = "local")]
    Make {
        household: Uuid,
        store: String,
        started: bool,
    },
}

#[derive(Serialize, Deserialize)]
pub enum Reply {
    Leads(Leads),
    Nowhere,
    /// The token was used before.
    Used,
    Done,
}

#[derive(Serialize, Deserialize)]
pub struct Door {
    /// Counts the changes of one household. A lower one that arrives later is old news.
    pub number: i64,
    pub key: String,
    pub until: Option<i64>,
    pub open: bool,
}

#[derive(Clone, Serialize, Deserialize)]
pub struct Leads {
    pub store: String,
    /// While it hasn't, its apps still use the server from before. Nothing but signing in and
    /// pairing works here until then.
    pub started: bool,
}

#[durable_object]
pub struct Directory {
    store: Store,
}

impl DurableObject for Directory {
    fn new(state: State, _: Env) -> Self {
        let store = Store::open(&state, AREAS);
        Self { store }
    }

    async fn fetch(&self, mut request: Request) -> WorkerResult<Response> {
        let call = objects::asked(&mut request).await;
        objects::answer(call.and_then(|call| self.answer(call)))
    }
}

impl Directory {
    fn answer(&self, call: Call) -> Result<Reply, Fault> {
        let now = now_ms() / 1000;
        match call {
            Call::Find(door) => self.find(&door, now),
            Call::Enter {
                token,
                until,
                address,
            } => {
                self.store.run(
                    "DELETE FROM used WHERE until < ?1->>'now'",
                    json!({"now": now}),
                )?;
                let new: Option<String> = self.store.one(
                    "INSERT INTO used (token, until) VALUES (?1->>'token', ?1->>'until')
                     ON CONFLICT DO NOTHING RETURNING json_quote(token) AS json",
                    json!({"token": token, "until": until}),
                )?;
                match new {
                    Some(_) => self.find(&address, now),
                    None => Ok(Reply::Used),
                }
            }
            Call::Doors { household, doors } => {
                self.store
                    .together(|| self.change_doors(household, &doors))?;
                self.store.run(
                    "DELETE FROM door WHERE until < ?1->>'now'",
                    json!({"now": now}),
                )?;
                Ok(Reply::Done)
            }
            #[cfg(feature = "local")]
            Call::Make {
                household,
                store,
                started,
            } => {
                self.store.run(
                    "INSERT INTO household (id, store, started) VALUES (?1->>'id', ?1->>'store', ?1->>'started')",
                    json!({"id": household, "store": store, "started": i64::from(started)}),
                )?;
                Ok(Reply::Done)
            }
        }
    }

    fn change_doors(&self, household: Uuid, doors: &[Door]) -> Result<(), Fault> {
        let last: Option<i64> = self.store.one(
            "SELECT CAST(doors AS TEXT) AS json FROM household WHERE id = ?1->>'household'",
            json!({"household": household}),
        )?;
        let last = must(last)?;
        for door in doors.iter().filter(|door| door.number > last) {
            let sql = if door.open {
                // An address is a parent in one household only. The first keeps it.
                "INSERT INTO door (key, household, until)
                 VALUES (?1->>'key', ?1->>'household', ?1->>'until')
                 ON CONFLICT DO UPDATE SET until = excluded.until WHERE household = excluded.household"
            } else {
                "DELETE FROM door WHERE key = ?1->>'key' AND household = ?1->>'household'"
            };
            self.store.run(
                sql,
                json!({"key": door.key, "household": household, "until": door.until}),
            )?;
            self.store.run(
                "UPDATE household SET doors = ?1->>'number' WHERE id = ?1->>'household'",
                json!({"household": household, "number": door.number}),
            )?;
        }
        Ok(())
    }

    fn find(&self, door: &str, now: i64) -> Result<Reply, Fault> {
        let leads = self.store.one(
            "SELECT json_object('store', store, 'started', json(iif(started, 'true', 'false'))) AS json
             FROM door JOIN household ON household.id = door.household
             WHERE key = ?1->>'key' AND (until IS NULL OR until > ?1->>'now')",
            json!({"key": door, "now": now}),
        )?;
        Ok(leads.map_or(Reply::Nowhere, Reply::Leads))
    }
}
