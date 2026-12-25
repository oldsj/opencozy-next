//! Wall screens: which ones there are, and what they may show. How one waits for its code to be entered is
//! in `pairing.rs`.
use super::{
    credentials::{self, Caller, New},
    views,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, created, nothing, ok},
    fault::{Fault, not_found, refused},
};
use api::{
    access::Kind,
    requests::{DisplaysChange, DisplaysRead},
    types::{Display, DisplaySession, NewDisplay},
};
use serde_json::{Value, json};
use uuid::Uuid;

/// Browsers keep no cookie for longer.
pub const LASTS_S: i64 = 400 * 24 * 60 * 60;
/// What every wall may show.
const TODAY: &str = "today";

pub fn read(look: &Look, caller: &Caller, wanted: DisplaysRead) -> Result<Answer, Fault> {
    match wanted {
        DisplaysRead::ListDisplays => ok(&displays(look, None)?),
        DisplaysRead::GetDisplaySession => ok(&DisplaySession {
            cards: views::cards(look, caller)?,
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
fn pair(change: &Change, caller: &Caller, new: &NewDisplay) -> Result<Answer, Fault> {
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
    for scope in &new.scopes {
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
        device: None,
        scopes: &scopes,
        children: None,
        name: new.name.trim(),
        lasts: Some(LASTS_S),
        public_key: None,
    };
    credentials::add(change, id, &new, door)?;
    created(&display(change, id)?)
}

/// What a wall hears when its code has been entered, or nothing if this isn't one of ours any more.
pub fn claim(look: &Look, door: &str) -> Result<Option<Answer>, Fault> {
    let display = match of_door(look, door)? {
        Some(id) => displays(look, Some(id))?.pop(),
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

pub fn display(look: &Look, id: Uuid) -> Result<Display, Fault> {
    displays(look, Some(id))?.pop().ok_or_else(not_found)
}

/// One of them or all, oldest first.
fn displays(look: &Look, only: Option<Uuid>) -> Result<Vec<Display>, Fault> {
    look.rows(
        // `json_patch` leaves out what is null.
        "SELECT json_patch('{}', json_object('id', id, 'name', name, 'scopes', json(scopes), 'viewId', view,
            'createdAt', strftime('%FT%TZ', created, 'unixepoch'),
            'expiresAt', strftime('%FT%TZ', until, 'unixepoch'))) AS json
         FROM credential LEFT JOIN wall_view ON wall_view.wall = credential.id
         WHERE kind = 'display' AND until > ?1->>'now' AND id = coalesce(?1->>'only', id)
         ORDER BY created, credential.rowid",
        json!({"only": only, "now": look.now.at.0}),
    )
}
