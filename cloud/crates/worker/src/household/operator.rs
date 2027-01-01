//! What only the operator asks, who runs the installation: making a family, starting it, and its backups.
//! No request leads here. `cloud/operator/` is the way in.
use super::{
    AREAS, Household, adults, backup, credentials, erase, import, jobs, line, people,
    push::{self, What},
    restore,
    work::Look,
};
use crate::{
    answer::{Answer, nothing, ok},
    directory, door,
    fault::{Fault, must, not_found, refuse},
    objects, runtime,
};
use api::types::{AdultEdit, ProfileColor};
use rules::day::{self, Now};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::collections::HashSet;
use uuid::Uuid;
use worker::Request;

#[derive(Serialize, Deserialize)]
pub enum Call {
    /// Which family this object has, and from which backup. No names.
    Who,
    /// Makes a family in this object, which has to be new. It hasn't started. The same one again finishes
    /// what stopped halfway.
    Make(Family),
    /// Adds a parent, an `AdultEdit`, for when nobody in the family can sign in any more. The others hear of it.
    AddParent(Value),
    /// Fills this family with what it had in the app from before, which is the request's body. If it isn't to
    /// `keep` it, it only says how it would have gone.
    Import { keep: bool },
    /// Whether this server counts from now on, or the one from before.
    Started(bool),
    /// Writes a backup now: its name.
    BackUp,
    /// Reads this one into this object, which has to be new. It rests until `TakeOver`.
    Restore(String),
    /// This object has the family from now on. Asked again, it goes on where it stopped.
    TakeOver {
        /// Goes on although the object from before doesn't answer, or the Directory knows of none.
        lost: bool,
        /// Parents who come in again although their address leads nowhere any more.
        parents: Vec<Uuid>,
    },
    /// Tells the Directory about every door that is open here, for when it has lost some.
    OpenDoors,
    /// What `Erase` would erase here: the family's name, how many children, and when it last changed.
    Holds,
    /// Erases all that is in this object, if it is only a copy. `object` is its own name, and `rest` as
    /// `Holds` said it.
    Erase { object: String, rest: String },
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Family {
    name: String,
    zone: String,
    parents: Vec<Parent>,
    children: Vec<NewChild>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Parent {
    name: String,
    email: String,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct NewChild {
    /// The one they had in the app from before, so that the import finds them.
    id: Option<Uuid>,
    name: String,
    color: Option<ProfileColor>,
}

pub async fn answer(household: &Household, call: Call, request: &mut Request) -> Answer {
    let done = done(household, call, request).await;
    done.unwrap_or_else(Answer::from)
}

async fn done(household: &Household, call: Call, request: &mut Request) -> Result<Answer, Fault> {
    if matches!(
        call,
        Call::Make(_) | Call::Restore(_) | Call::TakeOver { .. }
    ) {
        erase::not_erased(household).await?;
    }
    if household.store.is_empty() {
        match call {
            Call::Make(_) | Call::Restore(_) => household.store.migrate(AREAS)?,
            Call::Erase { .. } => {} // it says so
            _ => return Err(not_found()),
        }
    }
    // What an object says that the family has left is old: its backup would be the newest, and its doors would
    // let those in who were removed since.
    let at_home = matches!(
        call,
        Call::AddParent(_)
            | Call::Import { .. }
            | Call::Started(_)
            | Call::BackUp
            | Call::OpenDoors
    );
    if at_home && restore::stopped(household).await? {
        return restore::moved();
    }
    match call {
        Call::Who => who(household),
        Call::Make(family) => make(household, &family).await,
        Call::AddParent(new) => add_parent(household, new).await,
        Call::Import { keep } => import::import(household, request, keep).await,
        Call::Started(started) => start(household, started).await,
        Call::BackUp => ok(&backup::write(household).await?),
        Call::Restore(file) => restore::restore(household, &file).await,
        Call::TakeOver { lost, parents } => restore::take_over(household, lost, &parents).await,
        Call::OpenDoors => restore::open_doors(household).await,
        Call::Holds => erase::holds(household).await,
        Call::Erase { object, rest } => erase::erase(household, &object, &rest).await,
    }
}

fn who(household: &Household) -> Result<Answer, Fault> {
    let store = &household.store;
    if people::none_yet(store).is_ok() {
        return Err(not_found());
    }
    let source: Option<Option<String>> =
        store.one("SELECT json_quote(source) AS json FROM backup", json!({}))?;
    ok(&json!({
        "household": people::id(store)?, "resting": restore::resting(store)?, "backup": source.flatten(),
    }))
}

async fn make(household: &Household, family: &Family) -> Result<Answer, Fault> {
    let asked = runtime::hash(serde_json::to_string(family)?);
    if people::made_from(&household.store, &asked)? {
        restore::awake(&household.store)?;
        credentials::send_doors(household).await?;
        jobs::set_alarm(household).await?;
        return made(household);
    }
    people::none_yet(&household.store)?;
    let name = |name: &str| (1..=80).contains(&name.trim().chars().count());
    let named = family.parents.iter().map(|parent| &parent.name);
    let mut named = named.chain(family.children.iter().map(|child| &child.name));
    if !name(&family.name) || !named.all(|one| name(one)) {
        return refuse(422, "bad_name", "A name has 1 to 80 letters.");
    }
    let Some(zone) = day::zone(&family.zone) else {
        let words = "Write the time zone like America/New_York.";
        return refuse(422, "time_zone_unknown", words);
    };
    if family.parents.is_empty() {
        return refuse(422, "no_parent", "A family needs a parent.");
    }
    // The Directory hears of it first, so what can be refused here is refused before that.
    if family.children.len() > people::MOST_CHILDREN {
        return people::too_many_children();
    }
    let mut once = HashSet::new();
    let mut ids = family.children.iter().filter_map(|child| child.id);
    if !ids.all(|id| once.insert(id.to_string())) {
        return refuse(422, "same_twice", "A child's ID is in it twice.");
    }
    for parent in &family.parents {
        let door = must(door::of_address(&household.env, &parent.email))?;
        if !once.insert(door.clone()) {
            return refuse(422, "same_twice", "A parent's address is in it twice.");
        }
        let find = directory::Call::Find(door);
        if !matches!(
            objects::directory(&household.env, &find).await?,
            directory::Reply::Nowhere
        ) {
            let words = "A parent's address belongs to another household.";
            return refuse(409, "address_unavailable", words);
        }
    }

    let id = uuid::Builder::from_random_bytes(runtime::random()?).into_uuid();
    let new = directory::Call::Make {
        household: id,
        store: must(household.state.id().name())?,
        started: false,
    };
    let directory::Reply::Made(id) = objects::directory(&household.env, &new).await? else {
        let words = "The Directory knows another family in this object. Take a new one.";
        return refuse(409, "object_taken", words);
    };
    let at = household.at()?;
    let first_day = day::date_of(at, &zone);
    let now = Now {
        at,
        zone,
        first_day,
    };
    let done = household.change(&now, |change| {
        people::none_yet(&household.store)?;
        people::found(change, id, &family.name, &family.zone, &asked)?;
        for new in &family.parents {
            adults::add(change, new.name.trim(), &new.email)?;
        }
        for new in &family.children {
            let id = new.id.map_or_else(|| change.new_id(), Ok)?;
            people::add_child(change, id, &new.name, new.color)?;
        }
        Ok(())
    });
    household.settle().await; // the Directory hears of the parents' doors
    done?;
    made(household)
}

/// The family's IDs, the children's in the order in which they were named.
fn made(household: &Household) -> Result<Answer, Fault> {
    let now = household.now()?;
    let look = Look::new(&household.store, &now);
    let parents = adults::addresses(&look)?;
    let parents: Vec<_> = parents.into_iter().map(|(id, _)| id).collect();
    let children = people::children(&look, None)?;
    let children: Vec<_> = children.into_iter().map(|child| child.id).collect();
    ok(
        &json!({"household": people::id(&household.store)?, "parents": parents, "children": children}),
    )
}

async fn add_parent(household: &Household, new: Value) -> Result<Answer, Fault> {
    let Ok(new) = serde_json::from_value::<AdultEdit>(new) else {
        let words =
            "A parent has a name, up to 40 letters, and the email address of their Google account.";
        return refuse(422, "bad_parent", words);
    };
    adults::claim(household, &new.email).await?;
    let id = household.once(|change| {
        let id = adults::add_later(change, &new)?;
        push::parents(change, What::ParentAdded(id))?;
        Ok(id)
    });
    ok(&json!({"household": people::id(&household.store)?, "parent": id.await?}))
}

async fn start(household: &Household, started: bool) -> Result<Answer, Fault> {
    let call = directory::Call::Started {
        household: people::id(&household.store)?,
        started,
    };
    let told: Result<directory::Reply, Fault> = objects::directory(&household.env, &call).await;
    if !started {
        line::close_all(household); // also without an answer: the Directory may have heard it
    }
    told?;
    credentials::send_doors(household).await?;
    nothing()
}
