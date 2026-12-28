//! What ends by itself, and takes something with it that nobody would miss at once: a parent's sign-in on a
//! phone, and the app itself, on a phone or a child's device. They hear of it a week before and once more on
//! the last day. Both dates come with each registration for notifications (`push::register`), which the app
//! repeats whenever it starts.
use super::{
    credentials::Caller,
    jobs::Kind,
    push::{self, What},
    work::{Change, Look},
};
use crate::fault::Fault;
use api::access::Kind as Who;
use rules::Moment;
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

const DAY_S: i64 = 24 * 60 * 60;
const WEEK_S: i64 = 7 * DAY_S;
/// Nothing that ends lasts longer. A later time is a mistake.
const LONGEST_S: i64 = 2 * 365 * DAY_S;

pub const STEPS: &[&str] = &["
    -- It goes with the credential, so nobody hears about a phone or a device that is gone.
    CREATE TABLE ending (
        credential TEXT NOT NULL REFERENCES credential (id) ON DELETE CASCADE,
        thing TEXT NOT NULL CHECK (thing IN ('childs_app', 'phones_app', 'sign_in')),
        at INTEGER NOT NULL,
        told INTEGER NOT NULL DEFAULT 0 CHECK (told IN (0, 1, 2)), -- how many of the two warnings are over
        PRIMARY KEY (credential, thing)
    ) STRICT;
"];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum Thing {
    /// All parents hear of it.
    ChildsApp,
    /// Only the phone itself hears of these two.
    PhonesApp,
    SignIn,
}

#[derive(Deserialize)]
pub struct Ending {
    pub at: i64,
    told: u8,
    /// Without a child a device is refused, so its app is of no use to anybody.
    in_use: bool,
}

impl Ending {
    pub const fn last_day(&self) -> i64 {
        self.at - DAY_S
    }

    /// How a notification says when.
    pub const fn when(&self, now: Moment) -> &'static str {
        match (self.at - now.0 - 1).div_euclid(DAY_S) {
            ..=0 => "within a day",
            1 => "in two days",
            2 => "in three days",
            3 | 4 => "in a few days",
            _ => "in a week",
        }
    }
}

/// A phone or a device has registered: when its things end, as far as it knows.
pub fn heard(change: &Change, caller: &Caller, app: Option<jiff::Timestamp>) -> Result<(), Fault> {
    let app = app.map(jiff::Timestamp::as_second);
    if caller.kind == Who::Phone {
        know(change, Thing::SignIn, caller.id, caller.until)?;
        know(change, Thing::PhonesApp, caller.id, app)
    } else {
        know(change, Thing::ChildsApp, caller.id, app)
    }
}

fn know(change: &Change, thing: Thing, id: Uuid, at: Option<i64>) -> Result<(), Fault> {
    let now = change.now.at;
    let Some(at) = at.filter(|at| (now.0 + 1..=now.0 + LONGEST_S).contains(at)) else {
        return change.run(
            "DELETE FROM ending WHERE credential = ?1->>'id' AND thing = ?1->>'thing'",
            json!({"id": id, "thing": thing}),
        );
    };
    // Another end is another install, about which nobody has heard.
    change.run(
        "INSERT INTO ending (credential, thing, at) VALUES (?1->>'id', ?1->>'thing', ?1->>'at')
         ON CONFLICT DO UPDATE SET at = excluded.at, told = 0 WHERE at <> excluded.at",
        json!({"id": id, "thing": thing, "at": at}),
    )?;
    look_at(change, thing, id, now)
}

/// The app of this phone or device is signed in as another one now.
pub fn forget(change: &Change, id: Uuid) -> Result<(), Fault> {
    change.run(
        "DELETE FROM ending WHERE credential = ?1->>'id'",
        json!({"id": id}),
    )
}

/// The phone couldn't be reached. It hears it when it registers again.
pub fn unheard(change: &Change, thing: Thing, id: Uuid) -> Result<(), Fault> {
    change.run(
        "UPDATE ending SET told = 0 WHERE credential = ?1->>'id' AND thing = ?1->>'thing'",
        json!({"id": id, "thing": thing}),
    )
}

/// What there is to warn about now, if anything: it ends within a week, and is in use.
pub fn of(look: &Look, thing: Thing, id: Uuid) -> Result<Option<Ending>, Fault> {
    let now = look.now.at.0;
    let ending = known(look, thing, id)?;
    Ok(ending.filter(|it| it.in_use && it.at > now && it.at <= now + WEEK_S))
}

fn known(look: &Look, thing: Thing, id: Uuid) -> Result<Option<Ending>, Fault> {
    look.one(
        "SELECT json_object('at', at, 'told', told, 'in_use', json(iif(thing <> 'childs_app'
                OR children ->> '$[0]' IN (SELECT id FROM child WHERE archived IS NULL), 'true', 'false'))) AS json
         FROM ending JOIN credential ON credential.id = ending.credential
         WHERE credential.id = ?1->>'id' AND thing = ?1->>'thing'",
        json!({"id": id, "thing": thing}),
    )
}

fn look_at(change: &Change, thing: Thing, id: Uuid, when: Moment) -> Result<(), Fault> {
    let key = serde_json::to_string(&(thing, id))?;
    change.later(Kind::EndingSoon, &key, when)
}

/// The job: gives the warning that is due, and waits for the next.
pub fn soon(change: &Change, key: &str) -> Result<(), Fault> {
    let (thing, id): (Thing, Uuid) = serde_json::from_str(key)?;
    let now = change.now.at;
    let Some(ending) = known(change, thing, id)?.filter(|it| it.at > now.0) else {
        return Ok(()); // it is gone, or it is too late
    };
    let (week, last) = (Moment(ending.at - WEEK_S), Moment(ending.last_day()));
    if now < week {
        return look_at(change, thing, id, week);
    }
    if !ending.in_use {
        return look_at(change, thing, id, now + DAY_S); // a parent may give the device to another child
    }
    // The second one is news of the last day's first second, also when it is late: one that waited for that
    // moment because of a mute is then the same notification, and not another one.
    let (warning, at) = if now < last { (1, now) } else { (2, last) };
    if ending.told < warning {
        let what = What::Ends(thing, id);
        if thing == Thing::ChildsApp {
            push::parents_at(change, what, at)?;
        } else if !push::phone(change, id, what, at)? {
            return Ok(()); // it comes back here when it registers again
        }
        change.run(
            "UPDATE ending SET told = ?1->>'told' WHERE credential = ?1->>'id' AND thing = ?1->>'thing'",
            json!({"id": id, "thing": thing, "told": warning}),
        )?;
    }
    if warning == 1 {
        look_at(change, thing, id, last)?;
    }
    Ok(())
}
