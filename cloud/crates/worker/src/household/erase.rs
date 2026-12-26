//! Erasing a copy of a family for good: what a practice left behind, or the object that a family has moved out
//! of. The operator asks for this, after a look at what is in it.
//!
//! It can't hit a family's home, also not one that is being made at the same moment. Only an object itself asks the
//! Directory to become a home, and the Directory answers one call at a time. So either that call came first, and
//! it says no to erasing, or this one did, and it has noted that no family may ever be in this object again
//! (`erased` in `directory.rs`). Whatever is still on its way then is refused there. Without its answer nothing goes.
use super::{Household, commands, people, restore};
use crate::{
    answer::{Answer, ok},
    directory,
    fault::{Fault, must, not_found, refuse},
    objects,
    store::Store,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

#[derive(Serialize, Deserialize)]
struct Held {
    household: Uuid,
    name: String,
    children: u32,
    /// When somebody last did something here or came in, as far as that is kept.
    changed: String,
}

fn held(store: &Store) -> Result<Held, Fault> {
    must(store.one(
        "SELECT json_object('household', id, 'name', name, 'children', (SELECT count(*) FROM child),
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

/// What would go. `changed` from here has to be in the call that erases, so nobody erases what they haven't seen.
pub async fn holds(household: &Household) -> Result<Answer, Fault> {
    if people::none_yet(&household.store).is_ok() {
        return Err(not_found());
    }
    // One that was given up as lost hears now that the family is elsewhere.
    let resting = restore::stopped(household).await?;
    let Held {
        household,
        name,
        children,
        changed,
    } = held(&household.store)?;
    ok(&json!({
        "household": household, "name": name, "children": children, "changed": changed, "resting": resting,
    }))
}

pub async fn erase(household: &Household, object: &str, changed: &str) -> Result<Answer, Fault> {
    let store = &household.store;
    let me = must(household.state.id().name())?;
    if object != me {
        let words = "That names another object. Nothing was erased.";
        return refuse(409, "another_object", words);
    }
    if store.is_empty() || people::none_yet(store).is_ok() {
        return ok(&json!({"empty": true}));
    }
    may_go(store, changed)?;
    let call = directory::Call::Erase {
        household: people::id(store)?,
        store: me,
    };
    match objects::directory(&household.env, &call).await {
        Ok(directory::Reply::Done) => {}
        Ok(_) => {
            let words =
                "The Directory knows no other home of this family, so this one stays as it is.";
            return refuse(409, "no_other_home", words);
        }
        Err(_) => {
            let words = "The Directory doesn't answer. Nothing was erased.";
            return refuse(503, "no_answer", words);
        }
    }
    may_go(store, changed)?; // other calls ran while this one waited
    restore::stop(household).await?; // its sockets and its alarm
    store.erase().await?;
    ok(&json!({"empty": true}))
}

fn may_go(store: &Store, changed: &str) -> Result<(), Fault> {
    if !restore::resting(store)? {
        let words = "This object isn't resting: a family may be using it. Nothing was erased.";
        return refuse(409, "not_resting", words);
    }
    if held(store)?.changed != changed {
        let words = "That isn't when it last changed. Ask what it holds first. Nothing was erased.";
        return refuse(409, "not_what_it_holds", words);
    }
    Ok(())
}

/// An object that was erased, or was about to be, never gets a family again. It can't know that by itself.
pub async fn not_erased(household: &Household) -> Result<(), Fault> {
    let call = directory::Call::Erased(must(household.state.id().name())?);
    match objects::directory(&household.env, &call).await? {
        directory::Reply::Nowhere => Ok(()),
        _ => refuse(409, "erased", "This object was erased. Take a new one."),
    }
}
