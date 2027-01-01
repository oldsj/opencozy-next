//! The parents, and the addresses they sign in with.
//!
//! Nobody removes themselves or changes their own address. Whoever does it to another has just signed
//! in, so one parent whose address works always stays.
use super::{
    Household, calendar, claude,
    credentials::{self, Caller},
    devices, google, help,
    live::Topic,
    people, views,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, created, nothing, ok},
    directory, door,
    fault::{Fault, must, not_found, refuse},
    objects,
};
use api::{
    requests::{AdultsChange, AdultsRead, Request as Wanted},
    types::{Adult, AdultEdit, ListAdultsAnswer},
};
use serde_json::json;
use uuid::Uuid;

const MOST_ADULTS: usize = 10;
/// How long the Directory keeps an address for a household that is about to have it.
const CLAIM_S: i64 = 60 * 60;

pub fn read(look: &Look, caller: &Caller, wanted: AdultsRead) -> Result<Answer, Fault> {
    let AdultsRead::ListAdults = wanted;
    let items = adults(look, caller, None)?;
    ok(&ListAdultsAnswer { items })
}

pub fn change(change: &Change, caller: &Caller, wanted: AdultsChange) -> Result<Answer, Fault> {
    match wanted {
        AdultsChange::AddAdult { body } => {
            let id = add_later(change, &body)?;
            created(&adult(change, caller, id)?)
        }
        AdultsChange::UpdateAdult { adult_id, body } => {
            let before = adult(change, caller, adult_id)?;
            let address = door::plain_address(&body.email);
            if address != before.email {
                if before.you {
                    let words = "You can't change the address you sign in with. Another parent can. Or add a parent with the new address, sign in with it, and remove this one.";
                    return refuse(409, "own_account", words);
                }
                nobody_has(change, &address)?;
                shut_out(change, adult_id, &before.email)?;
                let_in(change, &address)?;
            }
            change.run(
                "UPDATE adult SET name = ?1->>'name', email = ?1->>'email' WHERE id = ?1->>'id'",
                json!({"id": adult_id, "name": body.name.trim(), "email": address}),
            )?;
            change.tell(Topic::Household, None);
            ok(&adult(change, caller, adult_id)?)
        }
        AdultsChange::RemoveAdult { adult_id, query } => {
            if caller.adult == Some(adult_id) {
                let words = "You can't remove yourself. Another parent can.";
                return refuse(409, "own_account", words);
            }
            remove(change, adult_id, query.with_made)?;
            nothing()
        }
    }
}

/// One more in a family that exists. The address has to be claimed before.
pub fn add_later(change: &Change, new: &AdultEdit) -> Result<Uuid, Fault> {
    if addresses(change)?.len() >= MOST_ADULTS {
        let words = format!("A household can have at most {MOST_ADULTS} parents.");
        return refuse(409, "too_many_adults", words);
    }
    add(change, &new.name, &new.email)
}

/// From now on whoever has this address can sign in, unless another household has them (`claim`).
pub fn add(change: &Change, name: &str, address: &str) -> Result<Uuid, Fault> {
    let id = change.new_id()?;
    let address = door::plain_address(address);
    nobody_has(change, &address)?;
    change.run(
        "INSERT INTO adult (id, name, email, created)
         VALUES (?1->>'id', ?1->>'name', ?1->>'email', ?1->>'now')",
        json!({"id": id, "name": name.trim(), "email": address, "now": change.now.at.0}),
    )?;
    let_in(change, &address)?;
    change.tell(Topic::Household, None);
    Ok(id)
}

/// They are out everywhere, at once. The calendars of their Google accounts go too, and perhaps what they
/// paired, made or added. What they did stays in the history.
pub fn remove(change: &Change, id: Uuid, with_made: bool) -> Result<(), Fault> {
    let address: Option<String> = change
        .returning(
            "UPDATE adult SET removed = ?1->>'now' WHERE id = ?1->>'id' AND removed IS NULL
             RETURNING json_quote(email) AS json",
            json!({"id": id, "now": change.now.at.0}),
        )?
        .pop();
    shut_out(change, id, &address.ok_or_else(not_found)?)?;
    google::disconnect_all_of(change, id)?;
    if with_made {
        credentials::remove_made_by(change, id)?;
        calendar::remove_links_of(change, id)?;
    }
    change.tell(Topic::Household, None);
    Ok(())
}

/// The same for the address that this request brings, if it brings one.
pub async fn claim_for(household: &Household, wanted: &Wanted) -> Result<(), Fault> {
    let Wanted::AdultsChange(
        AdultsChange::AddAdult { body } | AdultsChange::UpdateAdult { body, .. },
    ) = wanted
    else {
        return Ok(());
    };
    claim(household, &body.email).await
}

/// Makes sure that this address is no other household's, and keeps it for this one. Only the Directory can
/// say, so this waits, and comes before the change.
pub async fn claim(household: &Household, address: &str) -> Result<(), Fault> {
    let call = directory::Call::Claim {
        household: people::id(&household.store)?,
        door: must(door::of_address(&household.env, address))?,
        lasts: CLAIM_S,
    };
    match objects::directory(&household.env, &call).await? {
        directory::Reply::Done => Ok(()),
        _ => unavailable(),
    }
}

/// The same words whoever has it. That somebody is a parent elsewhere is nobody's business here.
fn unavailable() -> Result<(), Fault> {
    let words = "This address can't be used. Check it, or take another one.";
    refuse(409, "address_unavailable", words)
}

fn nobody_has(change: &Change, address: &str) -> Result<(), Fault> {
    let there: Option<Uuid> = change.one(
        "SELECT json_quote(id) AS json FROM adult WHERE email = ?1->>'email' AND removed IS NULL",
        json!({"email": address}),
    )?;
    there.map_or(Ok(()), |_| unavailable())
}

fn let_in(change: &Change, address: &str) -> Result<(), Fault> {
    credentials::open_door(change, &must(door::of_address(change.env, address))?, None)
}

/// Their address leads nowhere now, and all their sessions end, on phones, in assistants and on their own
/// wall screens too. What they have offered to a new device is no offer any more.
///
/// What only they may see goes here too, and not in `remove`: after another parent has changed their address,
/// whoever has the new one signs in as them. That is their own views, what they asked the AI service, and what their own
/// Claude proposed.
fn shut_out(change: &Change, id: Uuid, address: &str) -> Result<(), Fault> {
    let door = must(door::of_address(change.env, address))?;
    credentials::close_door(change, &door)?;
    change.run(
        "DELETE FROM code WHERE adult = ?1->>'id'",
        json!({"id": id}),
    )?;
    devices::withdraw_offers(change, id)?;
    credentials::remove_all_of(change, id)?;
    views::remove_all_of(change, id)?;
    claude::forget_parent(change, id)?;
    help::forget_parent(change, id)
}

/// Every parent who hasn't been removed: their ID and address.
pub fn addresses(look: &Look) -> Result<Vec<(Uuid, String)>, Fault> {
    look.rows(
        "SELECT json_array(id, email) AS json FROM adult WHERE removed IS NULL ORDER BY rowid",
        json!({}),
    )
}

fn adult(look: &Look, caller: &Caller, id: Uuid) -> Result<Adult, Fault> {
    let adult = adults(look, caller, Some(id))?.pop();
    adult.ok_or_else(not_found)
}

/// One parent or all of them, the longest here first.
fn adults(look: &Look, caller: &Caller, only: Option<Uuid>) -> Result<Vec<Adult>, Fault> {
    look.rows(
        "SELECT json_object('id', id, 'name', name, 'email', email,
            'you', json(iif(id = ?1->>'you', 'true', 'false'))) AS json
         FROM adult WHERE removed IS NULL AND id = coalesce(?1->>'only', id) ORDER BY created, rowid",
        json!({"only": only, "you": caller.adult}),
    )
}
