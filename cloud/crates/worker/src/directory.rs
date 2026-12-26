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

const AREAS: &[Area] = &[
    (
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
    ", "
    -- Objects whose data was erased. No family may be in one again, however late a call for that arrives: it
    -- would lead everybody to nothing.
    CREATE TABLE erased (store TEXT PRIMARY KEY) STRICT;
    CREATE TRIGGER erased_is_not_made BEFORE INSERT ON household
        WHEN EXISTS (SELECT 1 FROM erased WHERE store = NEW.store) BEGIN SELECT RAISE(ABORT, 'erased'); END;
    CREATE TRIGGER erased_is_not_moved_to BEFORE UPDATE OF store ON household
        WHEN EXISTS (SELECT 1 FROM erased WHERE store = NEW.store) BEGIN SELECT RAISE(ABORT, 'erased'); END;
    "],
    ),
    (
        "pairing",
        &["
    -- Wall screens that show a code, until a parent enters it.
    CREATE TABLE waiting (
        door TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        network TEXT NOT NULL, -- a keyed hash
        until INTEGER NOT NULL
    ) STRICT;
    "],
    ),
];

/// Starting to pair needs no sign-in, so there is an end to it: for all of them, and for one network.
const WAIT_AT_MOST: usize = 1000;
const WAIT_IN_ONE_NETWORK: usize = 20;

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
    /// Keeps the door of an address for this household, which is about to open it. For so many seconds.
    Claim {
        household: Uuid,
        door: String,
        lasts: i64,
    },
    /// Doors that a household opened or closed, if this object still has it. Sending them again changes nothing.
    Doors {
        household: Uuid,
        store: String,
        doors: Vec<Door>,
    },
    /// A wall screen waits behind this door for a parent to enter the code.
    Wait {
        door: String,
        code: String,
        network: String,
        until: i64,
    },
    /// Which wall shows this code?
    FindWall(String),
    /// Where is this household, and which doors lead there?
    Home(Uuid),
    /// From now on it is in this object. Of its doors these stay, and their changes are counted anew.
    /// If the Directory was lost and doesn't know it, it is told now, and counts it as started.
    Move {
        household: Uuid,
        store: String,
        doors: Vec<String>,
    },
    /// A new household, with no doors yet: `Made`. Asked again before it has any, it keeps its first ID.
    Make {
        household: Uuid,
        store: String,
        started: bool,
    },
    /// Its apps use this server from now on, or the one from before again.
    Started { household: Uuid, started: bool },
    /// Every household, for the operator.
    Homes,
    /// This object is about to erase its copy of this household: `Done`, and from now on no family can be in it.
    /// Unless it is any family's home, or this one's isn't `home` any more: `Taken`.
    Erase {
        household: Uuid,
        store: String,
        home: String,
    },
    /// Whether that was ever `Done` for this object: `Taken`, otherwise `Nowhere`.
    Erased(String),
    /// Whether it leaves everybody without an answer.
    #[cfg(feature = "local")]
    Quiet(bool),
    /// One statement, to make it wrong.
    #[cfg(feature = "local")]
    Run(String),
}

#[derive(Serialize, Deserialize)]
pub enum Reply {
    Leads(Leads),
    Nowhere,
    /// To nobody yet: a wall waits behind it.
    Waiting,
    /// The door of a waiting wall.
    Wall(String),
    /// There are too many.
    Busy,
    /// The token was used before.
    Used,
    Home(Home),
    /// It is another household's.
    Taken,
    /// Another object has this household now.
    Moved,
    Made(Uuid),
    Homes(Vec<serde_json::Value>),
    Done,
}

#[derive(Serialize, Deserialize)]
pub struct Home {
    pub store: String,
    pub started: bool,
    pub doors: Vec<String>,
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
    state: State,
    env: Env,
    store: Store,
    #[cfg(feature = "local")]
    quiet: std::cell::Cell<bool>,
}

impl DurableObject for Directory {
    fn new(state: State, env: Env) -> Self {
        let store = Store::open(&state, AREAS);
        Self {
            state,
            env,
            store,
            #[cfg(feature = "local")]
            quiet: std::cell::Cell::default(),
        }
    }

    async fn fetch(&self, mut request: Request) -> WorkerResult<Response> {
        let call = objects::asked(objects::DIRECTORY, &self.state, &self.env, &mut request).await;
        objects::answer(call.and_then(|call| self.answer(call)))
    }
}

impl Directory {
    fn answer(&self, call: Call) -> Result<Reply, Fault> {
        let now = now_ms() / 1000;
        #[cfg(feature = "local")]
        if self.quiet.get() && !matches!(call, Call::Quiet(_)) {
            return Err(Fault::Broken);
        }
        match call {
            Call::Find(door) => self.find(&door, now),
            Call::Enter {
                token,
                until,
                address,
            } => {
                // It was new enough when the Worker looked, but that can be a while ago. Below, nothing
                // remembers one this old any more.
                if until < now {
                    return Ok(Reply::Used);
                }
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
            Call::Claim {
                household,
                door,
                lasts,
            } => {
                self.store.run(
                    "DELETE FROM door WHERE until < ?1->>'now'",
                    json!({"now": now}),
                )?;
                // A door that is open for good stays so.
                self.store.run(
                    "INSERT INTO door (key, household, until)
                     VALUES (?1->>'key', ?1->>'household', ?1->>'until')
                     ON CONFLICT DO UPDATE SET until = excluded.until
                     WHERE household = excluded.household AND until IS NOT NULL",
                    json!({"key": door, "household": household, "until": now + lasts}),
                )?;
                let ours: Option<String> = self.store.one(
                    "SELECT json_quote(key) AS json FROM door
                     WHERE key = ?1->>'key' AND household = ?1->>'household'",
                    json!({"key": door, "household": household}),
                )?;
                Ok(ours.map_or(Reply::Taken, |_| Reply::Done))
            }
            Call::Doors {
                household,
                store,
                doors,
            } => {
                let work = || self.change_doors(household, &store, &doors);
                let reply = self.store.together(work)?;
                self.store.run(
                    "DELETE FROM door WHERE until < ?1->>'now'",
                    json!({"now": now}),
                )?;
                Ok(reply)
            }
            Call::Wait {
                door,
                code,
                network,
                until,
            } => self.wait(&door, &code, &network, now, until),
            Call::FindWall(code) => {
                let door = self.store.one(
                    "SELECT json_quote(door) AS json FROM waiting
                     WHERE code = ?1->>'code' AND until > ?1->>'now'",
                    json!({"code": code, "now": now}),
                )?;
                Ok(door.map_or(Reply::Nowhere, Reply::Wall))
            }
            Call::Home(household) => {
                // An address with an end is only claimed: nobody comes in with it.
                let home = self.store.one(
                    "SELECT json_object('store', store, 'started', json(iif(started, 'true', 'false')),
                        'doors', (SELECT json_group_array(key) FROM door
                        WHERE household = household.id
                            AND (until IS NULL OR until > ?1->>'now' AND key NOT LIKE 'address:%'))) AS json
                     FROM household WHERE id = ?1->>'household'",
                    json!({"household": household, "now": now}),
                )?;
                Ok(home.map_or(Reply::Nowhere, Reply::Home))
            }
            Call::Move {
                household,
                store,
                doors,
            } => {
                let values = json!({"household": household, "store": store, "doors": doors});
                self.store.together(|| {
                    self.store.run(
                        "INSERT INTO household (id, store, started) VALUES (?1->>'household', ?1->>'store', 1)
                         ON CONFLICT (id) DO UPDATE SET store = excluded.store, doors = 0",
                        values.clone(),
                    )?;
                    self.store.run(
                        "DELETE FROM door WHERE household = ?1->>'household'
                            AND key NOT IN (SELECT value FROM json_each(?1->'doors'))",
                        values,
                    )
                })?;
                Ok(Reply::Done)
            }
            Call::Make {
                household,
                store,
                started,
            } => {
                let id = self.store.one(
                    "INSERT INTO household (id, store, started) VALUES (?1->>'id', ?1->>'store', ?1->>'started')
                     ON CONFLICT (store) DO UPDATE SET store = excluded.store
                     WHERE started = 0 AND NOT EXISTS (SELECT 1 FROM door WHERE door.household = household.id)
                     RETURNING json_quote(id) AS json",
                    json!({"id": household, "store": store, "started": i64::from(started)}),
                )?;
                Ok(id.map_or(Reply::Taken, Reply::Made))
            }
            Call::Started { household, started } => {
                self.store.run(
                    "UPDATE household SET started = ?1->>'started' WHERE id = ?1->>'household'",
                    json!({"household": household, "started": i64::from(started)}),
                )?;
                Ok(Reply::Done)
            }
            Call::Homes => Ok(Reply::Homes(self.store.rows(
                "SELECT json_object('household', id, 'object', store, 'started', json(iif(started, 'true', 'false'))) AS json
                 FROM household ORDER BY rowid",
                json!({}),
            )?)),
            Call::Erase {
                household,
                store,
                home,
            } => {
                // In one statement, so that nothing comes between the check and the note.
                let noted: Option<String> = self.store.one(
                    "INSERT INTO erased (store) SELECT ?1->>'store'
                     WHERE EXISTS (SELECT 1 FROM household WHERE id = ?1->>'household' AND store = ?1->>'home')
                        AND NOT EXISTS (SELECT 1 FROM household WHERE store = ?1->>'store')
                     ON CONFLICT DO UPDATE SET store = excluded.store RETURNING json_quote(store) AS json",
                    json!({"household": household, "store": store, "home": home}),
                )?;
                Ok(noted.map_or(Reply::Taken, |_| Reply::Done))
            }
            Call::Erased(store) => {
                let erased: Option<bool> = self.store.one(
                    "SELECT 'true' AS json FROM erased WHERE store = ?1->>'store'",
                    json!({"store": store}),
                )?;
                Ok(erased.map_or(Reply::Nowhere, |_| Reply::Taken))
            }
            #[cfg(feature = "local")]
            Call::Quiet(quiet) => {
                self.quiet.set(quiet);
                Ok(Reply::Done)
            }
            #[cfg(feature = "local")]
            Call::Run(sql) => self.store.run(&sql, json!({})).map(|()| Reply::Done),
        }
    }

    fn change_doors(&self, household: Uuid, store: &str, doors: &[Door]) -> Result<Reply, Fault> {
        let known: Option<(String, i64)> = self.store.one(
            "SELECT json_array(store, doors) AS json FROM household WHERE id = ?1->>'household'",
            json!({"household": household}),
        )?;
        let (home, last) = must(known)?;
        // The numbers of an object that was given up as lost would hide the changes of the one that has it now.
        if home != store {
            return Ok(Reply::Moved);
        }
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
                // Whoever waited behind it has been let in, so their code is used up.
                "DELETE FROM waiting WHERE door = ?1->>'key'",
                json!({"key": door.key}),
            )?;
            self.store.run(
                "UPDATE household SET doors = ?1->>'number' WHERE id = ?1->>'household'",
                json!({"household": household, "number": door.number}),
            )?;
        }
        Ok(Reply::Done)
    }

    fn find(&self, door: &str, now: i64) -> Result<Reply, Fault> {
        let leads = self.store.one(
            "SELECT json_object('store', store, 'started', json(iif(started, 'true', 'false'))) AS json
             FROM door JOIN household ON household.id = door.household
             WHERE key = ?1->>'key' AND (until IS NULL OR until > ?1->>'now')",
            json!({"key": door, "now": now}),
        )?;
        if let Some(leads) = leads {
            return Ok(Reply::Leads(leads));
        }
        let waiting: Option<String> = self.store.one(
            "SELECT json_quote(door) AS json FROM waiting WHERE door = ?1->>'key' AND until > ?1->>'now'",
            json!({"key": door, "now": now}),
        )?;
        Ok(waiting.map_or(Reply::Nowhere, |_| Reply::Waiting))
    }

    fn wait(
        &self,
        door: &str,
        code: &str,
        network: &str,
        now: i64,
        until: i64,
    ) -> Result<Reply, Fault> {
        self.store.run(
            "DELETE FROM waiting WHERE until <= ?1->>'now'",
            json!({"now": now}),
        )?;
        let new: Option<String> = self.store.one(
            "INSERT INTO waiting (door, code, network, until)
             SELECT ?1->>'door', ?1->>'code', ?1->>'network', ?1->>'until'
             WHERE (SELECT count(*) FROM waiting) < ?1->>'most'
                AND (SELECT count(*) FROM waiting WHERE network = ?1->>'network') < ?1->>'most_here'
             ON CONFLICT DO NOTHING RETURNING json_quote(door) AS json",
            json!({
                "door": door, "code": code, "network": network, "until": until,
                "most": WAIT_AT_MOST, "most_here": WAIT_IN_ONE_NETWORK,
            }),
        )?;
        Ok(new.map_or(Reply::Busy, |_| Reply::Done))
    }
}
