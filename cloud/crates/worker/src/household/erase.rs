//! Erasing a copy of a family for good: what a practice left behind, or the object that a family has moved out
//! of. The operator asks for this, after a look at what is in it.
//!
//! It can't hit the only one that is left. The Directory has to name another object as the family's home, and that one
//! has to say itself that it has the family and is awake, because the Directory could be wrong.
//!
//! Nor can it hit one that becomes a home at the same moment. Only an object itself asks the Directory for that, and
//! the Directory answers one call at a time. So either that call came first, and it says no to erasing, or this one
//! did, and it has noted that no family may ever be in this object again (`erased` in `directory.rs`). Whatever is still
//! on its way then is refused there. Without its answer nothing goes.
use super::{Household, commands, people, restore};
use crate::{
    answer::{Answer, ok},
    directory,
    fault::{Fault, must, not_found, refuse},
    objects,
    store::{Store, was_erased},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
struct Held {
    household: Uuid,
    name: String,
    children: u32,
    #[serde(flatten)]
    seen: Seen,
    /// While it rests nothing changes, so this stands for all that is in it. Without one it doesn't rest.
    rest: Option<String>,
    /// If the Directory answers.
    #[serde(default)]
    home: Option<Home>,
}

/// How new it is. Only for the operator to see.
#[derive(Serialize, Deserialize)]
pub struct Seen {
    /// When somebody last did something here or came in, as far as that is kept.
    changed: String,
    /// The one that it was filled from.
    backup: Option<String>,
}

/// The object that the Directory names as the family's home, and what that one says itself, if it has the family.
#[derive(Serialize, Deserialize)]
struct Home {
    object: String,
    #[serde(flatten)]
    seen: Option<Seen>,
}

fn held(store: &Store) -> Result<Held, Fault> {
    must(store.one(
        "SELECT json_object('household', id, 'name', name, 'children', (SELECT count(*) FROM child),
            'rest', (SELECT iif(resting, rest, NULL) FROM backup), 'backup', (SELECT source FROM backup),
            'changed', (SELECT strftime('%FT%TZ', max(at), 'unixepoch') FROM (
                SELECT max(until) - ?1->>'kept' AS at FROM command
                UNION ALL SELECT max(at) FROM entry
                UNION ALL SELECT max(created) FROM credit
                UNION ALL SELECT max(created) FROM credential
                UNION ALL SELECT max(created) FROM adult))) AS json
         FROM household",
        json!({"kept": commands::KEEP_S}),
    )?)
}

/// What would go, and what would stay. It changes nothing.
pub async fn holds(household: &Household) -> Result<Answer, Fault> {
    if people::none_yet(&household.store).is_ok() {
        return Err(not_found());
    }
    let mut held = held(&household.store)?;
    let home = restore::home(household, held.household).await;
    if let Ok(Some(home)) = home {
        let seen = home_has(household, &home.store, held.household).await;
        let object = home.store;
        held.home = Some(Home { object, seen });
    }
    ok(&held)
}

/// The other end of `home_has`.
pub fn has(store: &Store, family: Uuid) -> Result<Option<Seen>, Fault> {
    let held = held(store)?;
    Ok((held.household == family).then_some(held.seen))
}

/// What the home has of this family. Nothing if it is this object, rests, has another family or doesn't answer.
async fn home_has(household: &Household, home: &str, family: Uuid) -> Option<Seen> {
    if household.state.id().name().as_deref() == Some(home) {
        return None;
    }
    let has = super::Call::Has(family);
    let answer = objects::household(&household.env, home, &has);
    objects::in_time(answer).await.ok().flatten()
}

pub async fn erase(household: &Household, object: &str, rest: &str) -> Result<Answer, Fault> {
    let (store, env) = (&household.store, &household.env);
    let me = must(household.state.id().name())?;
    if object != me {
        let words = "That names another object. Nothing was erased.";
        return refuse(409, "another_object", words);
    }
    if store.is_empty() || people::none_yet(store).is_ok() {
        return ok(&json!({"empty": true}));
    }
    may_go(store, rest)?;
    let family = people::id(store)?;
    let home = match restore::home(household, family).await {
        Ok(home) => home.map(|home| home.store).filter(|home| *home != me),
        Err(_) => return no_answer(),
    };
    let Some(home) = home else {
        return no_other_home();
    };
    if home_has(household, &home, family).await.is_none() {
        let words = "The object that the Directory names as the home doesn't say that it has this family. Nothing was erased.";
        return refuse(409, "home_unconfirmed", words);
    }
    let call = directory::Call::Erase {
        household: family,
        store: me,
        home,
    };
    match objects::directory(env, &call).await {
        Ok(directory::Reply::Done) => {}
        Ok(_) => return no_other_home(),
        Err(_) => return no_answer(),
    }
    may_go(store, rest)?; // other calls ran while this one waited
    restore::stop(household).await?; // its sockets and its alarm
    store.erase().await?;
    ok(&json!({"empty": true}))
}

fn may_go(store: &Store, asked: &str) -> Result<(), Fault> {
    let Some(rest) = held(store)?.rest else {
        let words = "This object isn't resting: a family may be using it. Nothing was erased.";
        return refuse(409, "not_resting", words);
    };
    if rest != asked {
        let words = "It has changed since that was shown. Ask what it holds. Nothing was erased.";
        return refuse(409, "changed_since", words);
    }
    Ok(())
}

fn no_other_home<T>() -> Result<T, Fault> {
    let words = "The Directory names no other home for this family, so this may be all there is. Nothing was erased.";
    refuse(409, "no_other_home", words)
}

fn no_answer<T>() -> Result<T, Fault> {
    let words = "The Directory doesn't answer. Nothing was erased.";
    refuse(503, "no_answer", words)
}

/// An object that was erased, or was about to be, never gets a family again. It can't know that by itself.
pub async fn not_erased(household: &Household) -> Result<(), Fault> {
    let call = directory::Call::Erased(must(household.state.id().name())?);
    match objects::directory(&household.env, &call).await? {
        directory::Reply::Nowhere => Ok(()),
        _ => was_erased(),
    }
}
