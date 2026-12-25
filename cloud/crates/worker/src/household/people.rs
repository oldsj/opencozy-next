//! The family: the household itself, its parents and its children.
use super::{
    credentials::{self, Caller},
    inbox,
    live::Topic,
    push::{self, What},
    work::{Change, Look},
};
use crate::{
    answer::{Answer, created, ok},
    door,
    fault::{Fault, must, not_found, refuse, stale},
    store::Store,
};
use api::{
    access::Kind,
    requests::{AuthRead, ChildrenChange, ChildrenRead, HouseholdChange, HouseholdRead},
    types::{Child, Household, ListChildrenAnswer, Me, MeAdult, ProfileColor},
};
use rules::{Moment, Now, day};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

/// The most children that aren't archived.
pub const MOST_CHILDREN: usize = 20;

/// What new children get, in this order.
const COLORS: [ProfileColor; 8] = [
    ProfileColor::Sky,
    ProfileColor::Sage,
    ProfileColor::Lilac,
    ProfileColor::Peach,
    ProfileColor::Butter,
    ProfileColor::Teal,
    ProfileColor::Rose,
    ProfileColor::Sand,
];

pub const STEPS: &[&str] = &["
    CREATE TABLE household (
        one INTEGER PRIMARY KEY CHECK (one = 1), -- there is one row
        id TEXT NOT NULL,
        name TEXT NOT NULL,
        zone TEXT NOT NULL,
        first_day TEXT NOT NULL, -- nothing from before it counts here
        version INTEGER NOT NULL DEFAULT 1
    ) STRICT;

    CREATE TABLE adult (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL, -- as `door::plain_address` writes it
        created INTEGER NOT NULL,
        removed INTEGER -- they stay in the history
    ) STRICT;
    CREATE UNIQUE INDEX adult_email ON adult (email) WHERE removed IS NULL;

    CREATE TABLE child (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        created INTEGER NOT NULL,
        archived INTEGER,
        version INTEGER NOT NULL DEFAULT 1
    ) STRICT;
"];

/// The time, with this family's zone and first day.
pub fn now(store: &Store, at: Moment) -> Result<Now, Fault> {
    #[derive(Deserialize)]
    struct Row {
        zone: String,
        first_day: jiff::civil::Date,
    }
    let row: Option<Row> = store.one(
        "SELECT json_object('zone', zone, 'first_day', first_day) AS json FROM household",
        json!({}),
    )?;
    let Row { zone, first_day } = must(row)?;
    let zone = must(day::zone(&zone))?;
    Ok(Now {
        at,
        zone,
        first_day,
    })
}

pub fn id(store: &Store) -> Result<Uuid, Fault> {
    must(store.one("SELECT json_quote(id) AS json FROM household", json!({}))?)
}

/// Refuses when this object has a family.
pub fn none_yet(store: &Store) -> Result<(), Fault> {
    let there: Option<bool> = store.one("SELECT 'true' AS json FROM household", json!({}))?;
    match there {
        Some(_) => refuse(409, "not_empty", "There is a family in this object."),
        None => Ok(()),
    }
}

/// The first row, whose first day is today.
pub fn found(change: &Change, id: Uuid, name: &str, zone: &str) -> Result<(), Fault> {
    change.run(
        "INSERT INTO household (one, id, name, zone, first_day)
         VALUES (1, ?1->>'id', ?1->>'name', ?1->>'zone', ?1->>'first_day')",
        json!({"id": id, "name": name.trim(), "zone": zone, "first_day": change.now.first_day}),
    )
}

/// One child, archived or not.
pub fn child(look: &Look, id: Uuid) -> Result<Child, Fault> {
    let child = children(look, Some(id))?.pop();
    child.ok_or_else(not_found)
}

/// One child whose things can still change.
pub fn live_child(look: &Look, id: Uuid) -> Result<Child, Fault> {
    let child = child(look, id)?;
    if child.archived {
        return refuse(
            409,
            "child_archived",
            "That child is archived. Restore them first.",
        );
    }
    Ok(child)
}

/// One child or all of them, oldest first.
pub fn children(look: &Look, only: Option<Uuid>) -> Result<Vec<Child>, Fault> {
    look.rows(
        "SELECT json_object('id', id, 'name', name, 'color', color, 'version', version,
            'archived', json(iif(archived IS NULL, 'false', 'true'))) AS json
         FROM child WHERE id = coalesce(?1->>'only', id) ORDER BY created, rowid",
        json!({"only": only}),
    )
}

pub fn read_me(look: &Look, caller: &Caller, wanted: AuthRead) -> Result<Answer, Fault> {
    match wanted {
        AuthRead::GetMe => ok(&my(look, caller)?),
    }
}

/// Whoever is asking, as the apps know a parent.
pub fn my(look: &Look, caller: &Caller) -> Result<Me, Fault> {
    let (adult, signed_in) = must(caller.adult.zip(caller.signed_in))?;
    me(look, adult, signed_in)
}

pub fn me(look: &Look, adult: Uuid, signed_in: i64) -> Result<Me, Fault> {
    let adult: Option<MeAdult> = look.one(
        "SELECT json_object('id', id, 'name', name, 'email', email) AS json FROM adult WHERE id = ?1->>'id'",
        json!({"id": adult}),
    )?;
    Ok(Me {
        adult: must(adult)?,
        household: household(look)?,
        signed_in_at: must(jiff::Timestamp::from_second(signed_in).ok())?,
    })
}

fn household(look: &Look) -> Result<Household, Fault> {
    must(look.one(
        "SELECT json_object('id', id, 'name', name, 'timeZone', zone, 'version', version) AS json FROM household",
        json!({}),
    )?)
}

pub fn read_household(look: &Look, _: &Caller, wanted: HouseholdRead) -> Result<Answer, Fault> {
    match wanted {
        HouseholdRead::GetHousehold => ok(&household(look)?),
        HouseholdRead::GetStarted => Err(not_found()), // the Worker answers it: `front.rs`
    }
}

pub fn change_household(
    change: &Change,
    _: &Caller,
    wanted: HouseholdChange,
) -> Result<Answer, Fault> {
    let HouseholdChange::UpdateHousehold { body } = wanted;
    let before = household(change)?;
    if before.version != body.expected_version {
        let words = "Someone else changed this while you were editing. It now shows their version; check it and save again.";
        return refuse(409, "version_conflict", words);
    }
    let zone = body.time_zone.unwrap_or(before.time_zone);
    if day::zone(&zone).is_none() {
        let words = "Choose a time zone from the list.";
        return refuse(422, "time_zone_unknown", words);
    }
    let name = body.name.unwrap_or(before.name);
    change.run(
        "UPDATE household SET name = ?1->>'name', zone = ?1->>'zone', version = version + 1",
        json!({"name": name.trim(), "zone": zone}),
    )?;
    change.tell(Topic::Household, None);
    ok(&household(change)?)
}

pub fn read_children(look: &Look, caller: &Caller, wanted: ChildrenRead) -> Result<Answer, Fault> {
    match wanted {
        ChildrenRead::ListChildren { query } => {
            let archived = query.include_archived && caller.is_adult();
            let mut items = children(look, None)?;
            items.retain(|one| caller.may_act_for(one.id) && (archived || !one.archived));
            ok(&ListChildrenAnswer { items })
        }
        ChildrenRead::GetChild { child_id } => ok(&child(look, child_id)?),
    }
}

pub fn change_children(
    change: &Change,
    _: &Caller,
    wanted: ChildrenChange,
) -> Result<Answer, Fault> {
    match wanted {
        ChildrenChange::CreateChild { body } => {
            let id = add_child(change, change.new_id()?, &body.name, body.color)?;
            created(&child(change, id)?)
        }
        ChildrenChange::UpdateChild { child_id, body } => {
            let before = child(change, child_id)?;
            if before.version != body.expected_version {
                return Err(stale("child"));
            }
            if before.archived && !body.archived {
                room_for_one(change)?;
            }
            if body.archived && !before.archived {
                // The inbox doesn't show an archived child's things.
                for item in inbox::waiting(change)? {
                    if item.child.id == child_id {
                        push::parents(change, What::Answered(item.id))?;
                    }
                }
            }
            change.run(
                "UPDATE child SET name = ?1->>'name', version = version + 1,
                    archived = iif(?1->>'archived', coalesce(archived, ?1->>'now'), NULL)
                 WHERE id = ?1->>'id'",
                json!({"id": child_id, "name": body.name.trim(), "archived": body.archived, "now": change.now.at.0}),
            )?;
            change.tell(Topic::Children, None);
            ok(&child(change, child_id)?)
        }
    }
}

pub fn add_child(
    change: &Change,
    id: Uuid,
    name: &str,
    color: Option<ProfileColor>,
) -> Result<Uuid, Fault> {
    let next = COLORS.into_iter().cycle().nth(room_for_one(change)?);
    change.run(
        "INSERT INTO child (id, name, color, created)
         VALUES (?1->>'id', ?1->>'name', ?1->>'color', ?1->>'now')",
        json!({"id": id, "name": name.trim(), "color": color.or(next), "now": change.now.at.0}),
    )?;
    change.tell(Topic::Children, None);
    Ok(id)
}

/// How many there are, if there can be one more.
fn room_for_one(change: &Change) -> Result<usize, Fault> {
    let mut there = children(change, None)?;
    there.retain(|child| !child.archived);
    if there.len() >= MOST_CHILDREN {
        return too_many_children();
    }
    Ok(there.len())
}

pub fn too_many_children<T>() -> Result<T, Fault> {
    let words = format!("A household can have at most {MOST_CHILDREN} children.");
    refuse(409, "too_many_children", words)
}

/// Every parent who hasn't been removed: their ID and address.
pub fn adults(look: &Look) -> Result<Vec<(Uuid, String)>, Fault> {
    look.rows(
        "SELECT json_array(id, email) AS json FROM adult WHERE removed IS NULL",
        json!({}),
    )
}

/// From now on whoever has this address can sign in, unless another household has them.
pub fn add_adult(change: &Change, name: &str, address: &str) -> Result<Uuid, Fault> {
    let id = change.new_id()?;
    change.run(
        "INSERT INTO adult (id, name, email, created)
         VALUES (?1->>'id', ?1->>'name', ?1->>'email', ?1->>'now')",
        json!({
            "id": id, "name": name, "email": door::plain_address(address), "now": change.now.at.0,
        }),
    )?;
    let door = must(door::of_address(change.env, address))?;
    credentials::open_door(change, &door, None)?;
    Ok(id)
}

/// Ends all of their sessions, on phones and in assistants too.
pub fn remove_adult(change: &Change, adult: Uuid) -> Result<(), Fault> {
    let address: Option<String> = change
        .returning(
            "UPDATE adult SET removed = ?1->>'now' WHERE id = ?1->>'id' AND removed IS NULL
             RETURNING json_quote(email) AS json",
            json!({"id": adult, "now": change.now.at.0}),
        )?
        .pop();
    let address = address.ok_or_else(not_found)?;
    let door = must(door::of_address(change.env, &address))?;
    credentials::close_door(change, &door)?;
    change.run(
        "DELETE FROM code WHERE adult = ?1->>'id'",
        json!({"id": adult}),
    )?;
    let theirs = [Kind::Adult, Kind::Phone, Kind::Assistant];
    credentials::remove(change, &theirs, &adult.to_string())?;
    Ok(())
}
