//! What tests and `make dev` need and no installation has: made-up families, a clock that can be
//! moved, and a look into the tables. None of it is in the build that ships; a test makes sure.
use super::{
    Household, adults, credentials, credentials::New, devices, displays, jobs, people, sessions,
    work::Change,
};
use crate::{directory, fault::Fault, objects, store::Store};
use api::{access::Kind, types::Platform};
use jiff::civil::Date;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

pub const STEPS: &[&str] = &[
    "
    CREATE TABLE clock (one INTEGER PRIMARY KEY CHECK (one = 1), seconds INTEGER NOT NULL) STRICT;
    INSERT INTO clock (one, seconds) VALUES (1, 0);
",
    "
    -- Whether backups do.
    ALTER TABLE clock ADD COLUMN crashes INTEGER NOT NULL DEFAULT 0;
",
];

/// Asked by `local/world.mjs`, straight at the object. No request from outside gets here.
#[derive(Serialize, Deserialize)]
pub enum Call {
    /// Makes this the household with this name: its adults' and its children's IDs.
    Make {
        store: String,
        name: String,
        zone: String,
        first_day: Date,
        started: bool,
        /// Name and address.
        adults: Vec<(String, String)>,
        children: Vec<String>,
    },
    /// A credential of any kind: its ID and token.
    Issue {
        kind: Kind,
        adult: Option<Uuid>,
        device: Option<Uuid>,
        scopes: Vec<String>,
        children: Option<Vec<Uuid>>,
        name: String,
        public_key: Option<String>,
    },
    /// Also the only one, which the app refuses.
    RemoveAdult(Uuid),
    /// So many seconds go by.
    Pass(i64),
    /// Seals a text, or opens one.
    Seal {
        purpose: String,
        place: String,
        text: String,
        open: bool,
    },
    /// Panics in the middle of a change, with a person's words in the message: the worst that a
    /// mistake of ours could do.
    Crash,
    /// The rows of a SELECT that names its column `json`.
    Rows(String),
}

#[derive(Serialize, Deserialize)]
pub struct Made {
    household: Uuid,
    adults: Vec<Uuid>,
    children: Vec<Uuid>,
}

pub fn shifted(store: &Store) -> Result<i64, Fault> {
    let seconds = store.one("SELECT CAST(seconds AS TEXT) AS json FROM clock", json!({}))?;
    Ok(seconds.unwrap_or(0))
}

impl Household {
    pub async fn local(&self, call: Call) -> Result<Value, Fault> {
        match call {
            Call::Make {
                store,
                name,
                zone,
                first_day,
                started,
                adults: parents,
                children,
            } => {
                self.store.migrate(super::AREAS)?;
                let id = uuid::Builder::from_random_bytes(crate::runtime::random()?).into_uuid();
                let make = directory::Call::Make {
                    household: id,
                    store,
                    started,
                };
                let _: directory::Reply = objects::directory(&self.env, &make).await?;
                self.store.run(
                    "INSERT INTO household (one, id, name, zone, first_day)
                     VALUES (1, ?1->>'id', ?1->>'name', ?1->>'zone', ?1->>'first_day')",
                    json!({"id": id, "name": name, "zone": zone, "first_day": first_day}),
                )?;
                let made = self
                    .once(|change| {
                        let adult =
                            |(name, email): &(String, String)| adults::add(change, name, email);
                        let child =
                            |name: &String| people::add_child(change, change.new_id()?, name, None);
                        Ok(Made {
                            household: id,
                            adults: parents.iter().map(adult).collect::<Result<_, _>>()?,
                            children: children.iter().map(child).collect::<Result<_, _>>()?,
                        })
                    })
                    .await?;
                Ok(serde_json::to_value(made)?)
            }
            Call::Issue {
                kind,
                adult,
                device,
                scopes,
                children,
                name,
                public_key,
            } => {
                let new = New {
                    kind,
                    adult,
                    maker: None,
                    device,
                    scopes: &scopes,
                    children: children.as_deref(),
                    name: &name,
                    lasts: match kind {
                        Kind::Adult => Some(sessions::WEB_S),
                        Kind::Phone => Some(sessions::PHONE_S),
                        Kind::DeviceWeb => Some(devices::PAGE_S),
                        Kind::Display => Some(displays::LASTS_S),
                        _ => None,
                    },
                    public_key: public_key.as_deref(),
                };
                let issue = |change: &Change| {
                    let issued = credentials::issue(change, &new)?;
                    if kind == Kind::Device {
                        devices::add(change, issued.0, Platform::Ios)?;
                    }
                    Ok(issued)
                };
                let issued = self.once(issue).await?;
                Ok(serde_json::to_value(issued)?)
            }
            Call::RemoveAdult(adult) => {
                self.once(|change| adults::remove(change, adult, false))
                    .await?;
                Ok(Value::Null)
            }
            Call::Pass(seconds) => {
                self.store.run(
                    "UPDATE clock SET seconds = seconds + ?1->>'seconds'",
                    json!({"seconds": seconds}),
                )?;
                jobs::set_alarm(self).await?;
                Ok(Value::Null)
            }
            Call::Seal {
                purpose,
                place,
                text,
                open,
            } => {
                let seal = self.seal(purpose.leak())?;
                let done = if open {
                    seal.open_text(&place, &text)
                } else {
                    seal.close_text(&place, &text)
                };
                Ok(done?.into())
            }
            Call::Crash => self.once(crash).await,
            Call::Rows(sql) => Ok(self.store.rows::<Value>(&sql, json!({}))?.into()),
        }
    }
}

#[expect(clippy::panic, reason = "a test needs a crash")]
pub fn may_crash(store: &Store) -> Result<(), Fault> {
    let sql = "SELECT CAST(crashes AS TEXT) AS json FROM clock";
    match store.one(sql, json!({}))? {
        Some(1) => panic!("in the backup"),
        _ => Ok(()),
    }
}

#[expect(clippy::panic, reason = "a test needs a crash")]
fn crash(change: &Change) -> Result<Value, Fault> {
    let set = "UPDATE household SET name = 'Half done' RETURNING json_quote(id) AS json";
    let household: Vec<Uuid> = change.returning(set, json!({}))?;
    panic!("{household:?}")
}
