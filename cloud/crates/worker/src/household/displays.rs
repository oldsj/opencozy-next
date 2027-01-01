//! Wall screens: which ones there are, and what they may show. How one waits for its code to be entered is
//! in `pairing.rs`.
use super::{
    Asked, Household,
    credentials::{self, Caller, New},
    people,
    push::{self, What},
    views,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, created, nothing, ok},
    fault::{Fault, must, not_found, refused},
};
use api::{
    access::Kind,
    requests::{DisplaysChange, DisplaysRead},
    types::{Display, DisplaySession, NewDisplay},
};
use rules::Now;
use serde::Deserialize;
use serde_json::{Value, json};
use uuid::Uuid;

/// Browsers keep no cookie for longer.
pub const LASTS_S: i64 = 400 * 24 * 60 * 60;
/// So long after it was paired, a wall's networks are taken as its home's: IPv4 and IPv6 count as two.
const SETTLES_S: i64 = 60 * 60;
const DAY_S: i64 = 24 * 60 * 60;
/// So many networks are remembered for each wall, the last ones it used.
const NETWORKS: i64 = 8;
/// What every wall may show.
const TODAY: &str = "today";

pub const STEPS: &[&str] = &["
    -- Where each wall has been. It says whether a network is another one, and nothing about which.
    CREATE TABLE wall_network (
        wall TEXT NOT NULL REFERENCES credential (id) ON DELETE CASCADE,
        network TEXT NOT NULL, -- a keyed hash
        used INTEGER NOT NULL, -- the day it was last used, in seconds
        PRIMARY KEY (wall, network)
    ) STRICT;
"];

/// Parents hear when a wall turns up on a network where it hasn't been: somebody may have taken it.
pub fn notice_network(
    household: &Household,
    now: &Now,
    caller: &Caller,
    asked: &Asked,
) -> Result<(), Fault> {
    let Some(network) = asked.network.as_deref().filter(|_| caller.is_wall()) else {
        return Ok(());
    };
    #[derive(Deserialize)]
    struct Before {
        /// Whether the wall was here today. `None` if it never was.
        today: Option<bool>,
        settled: bool,
    }
    let day = now.at.0 - now.at.0.rem_euclid(DAY_S);
    let at =
        json!({"wall": caller.id, "network": network, "day": day, "settles": now.at.0 - SETTLES_S});
    let before: Option<Before> = Look::new(&household.store, now).one(
        "SELECT json_object(
            'today', json((SELECT iif(used >= ?1->>'day', 'true', 'false') FROM wall_network
                WHERE wall = credential.id AND network = ?1->>'network')),
            'settled', json(iif(created <= ?1->>'settles', 'true', 'false'))) AS json
         FROM credential WHERE id = ?1->>'wall'",
        at.clone(),
    )?;
    let Some(before) = before.filter(|before| before.today != Some(true)) else {
        return Ok(());
    };
    household.change(now, |change| {
        change.run(
            "INSERT INTO wall_network (wall, network, used)
             VALUES (?1->>'wall', ?1->>'network', ?1->>'day')
             ON CONFLICT (wall, network) DO UPDATE SET used = excluded.used",
            at,
        )?;
        change.run(
            "DELETE FROM wall_network WHERE wall = ?1->>'wall' AND network NOT IN (
                SELECT network FROM wall_network WHERE wall = ?1->>'wall'
                ORDER BY used DESC, rowid DESC LIMIT ?1->>'most')",
            json!({"wall": caller.id, "most": NETWORKS}),
        )?;
        if before.today.is_none() && before.settled {
            push::parents(change, What::WallMoved(caller.id))?;
        }
        Ok(())
    })
}

pub fn read(look: &Look, caller: &Caller, wanted: DisplaysRead) -> Result<Answer, Fault> {
    match wanted {
        DisplaysRead::ListDisplays => ok(&displays(look, caller.adult, None)?),
        DisplaysRead::GetDisplaySession => ok(&DisplaySession {
            household: people::household(look)?,
            owner_id: look.one(
                "SELECT json_quote(owner) AS json FROM credential
                 WHERE id = ?1->>'wall' AND kind = 'display' AND owner IS NOT NULL",
                json!({"wall": caller.id}),
            )?,
            pages: views::pages(look, caller)?,
            scopes: serde_json::from_value(json!(caller.scopes))?,
        }),
    }
}

pub fn change(change: &Change, caller: &Caller, wanted: DisplaysChange) -> Result<Answer, Fault> {
    match wanted {
        DisplaysChange::CreateDisplay { body } => pair(change, caller, &body),
        DisplaysChange::RevokeDisplay { display_id } => {
            if credentials::remove(change, &[Kind::Display], &display_id.to_string())? {
                nothing()
            } else {
                Err(not_found())
            }
        }
        DisplaysChange::StartDisplayPairing | DisplaysChange::ClaimDisplayPairing => {
            Err(not_found()) // the Worker answers them: `pairing.rs`
        }
    }
}

/// The wall that shows this code is this family's from now on.
fn pair(change: &Change, caller: &Caller, body: &NewDisplay) -> Result<Answer, Fault> {
    let no_such_code = || {
        let words =
            "No display is showing that code. Check it, or start pairing again on the display.";
        refused(404, "no_such_code", words)
    };
    let door = caller.wall.as_deref().ok_or_else(no_such_code)?;
    // Another parent was faster, and the Directory hasn't heard of it yet.
    if of_door(change, door)?.is_some() {
        return Err(no_such_code());
    }
    let mut scopes = vec![TODAY.to_owned()];
    for scope in &body.scopes {
        if let Value::String(scope) = json!(scope)
            && scope != TODAY
        {
            scopes.push(scope);
        }
    }
    let id = change.new_id()?;
    let new = New {
        kind: Kind::Display,
        adult: None,
        maker: caller.adult,
        device: None,
        scopes: &scopes,
        children: None,
        name: body.name.trim(),
        lasts: Some(LASTS_S),
        public_key: None,
    };
    credentials::add(change, id, &new, door)?;
    if body.mine == Some(true) {
        credentials::give(change, id, must(caller.adult)?)?;
    }
    created(&display(change, caller.adult, id)?)
}

/// What a wall hears when its code has been entered, or nothing if this isn't one of ours any more.
pub fn claim(look: &Look, door: &str) -> Result<Option<Answer>, Fault> {
    let display = match of_door(look, door)? {
        Some(id) => displays(look, None, Some(id))?.pop(),
        None => None,
    };
    display.map(|display| ok(&display)).transpose()
}

fn of_door(look: &Look, door: &str) -> Result<Option<Uuid>, Fault> {
    look.one(
        "SELECT json_quote(id) AS json FROM credential WHERE door = ?1->>'door' AND kind = 'display'",
        json!({"door": door}),
    )
}

pub fn display(look: &Look, viewer: Option<Uuid>, id: Uuid) -> Result<Display, Fault> {
    let display = displays(look, viewer, Some(id))?.pop();
    display.ok_or_else(not_found)
}

/// One of them or all, oldest first, as this parent sees them: without the views that are another's own.
fn displays(look: &Look, viewer: Option<Uuid>, only: Option<Uuid>) -> Result<Vec<Display>, Fault> {
    look.rows(
        // `json_patch` leaves out what is null.
        "SELECT json_patch('{}', json_object('id', id, 'name', name, 'scopes', json(scopes),
            'viewIds', json((SELECT json_group_array(id) FROM (SELECT view.id FROM wall_page JOIN view ON view.id = wall_page.view
                WHERE wall_page.wall = credential.id AND (view.owner IS NULL OR view.owner = ?1->>'viewer')
                ORDER BY wall_page.place))),
            'owner', json((SELECT json_object('id', adult.id, 'name', adult.name) FROM adult WHERE adult.id = credential.owner)),
            'madeBy', json((SELECT json_object('id', adult.id, 'name', adult.name) FROM adult WHERE adult.id = maker)),
            'createdAt', strftime('%FT%TZ', created, 'unixepoch'),
            'expiresAt', strftime('%FT%TZ', until, 'unixepoch'))) AS json
         FROM credential WHERE kind = 'display' AND until > ?1->>'now' AND id = coalesce(?1->>'only', id)
         ORDER BY created, rowid",
        json!({"only": only, "viewer": viewer, "now": look.now.at.0}),
    )
}
