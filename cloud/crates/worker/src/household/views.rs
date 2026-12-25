//! Dashboard views: which of the wall's own cards a screen shows, and in what order. A view says
//! nothing about what a wall may see: that stays with its scopes.
use super::{
    credentials::Caller,
    displays,
    live::Topic,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, created, nothing, ok},
    fault::{Fault, not_found, refuse, stale},
};
use api::{
    requests::{ViewsChange, ViewsRead},
    types::{CardKind, View, ViewCard, ViewList},
};
use serde_json::json;
use uuid::Uuid;

const MOST_VIEWS: usize = 20;

pub const STEPS: &[&str] = &["
    CREATE TABLE view (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        cards TEXT NOT NULL, -- a JSON list of {kind, size}
        version INTEGER NOT NULL DEFAULT 1
    ) STRICT;

    -- Which wall screen shows which. One without a row shows the standard wall.
    CREATE TABLE wall_view (
        wall TEXT PRIMARY KEY REFERENCES credential (id) ON DELETE CASCADE,
        view TEXT NOT NULL REFERENCES view (id) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX wall_view_view ON wall_view (view);
"];

pub fn read(look: &Look, _: &Caller, wanted: ViewsRead) -> Result<Answer, Fault> {
    match wanted {
        ViewsRead::ListViews => ok(&ViewList {
            views: views(look, None)?,
        }),
    }
}

pub fn change(change: &Change, _: &Caller, wanted: ViewsChange) -> Result<Answer, Fault> {
    let answer = match wanted {
        ViewsChange::CreateView { body } => {
            each_once(&body.cards)?;
            if views(change, None)?.len() >= MOST_VIEWS {
                let words = format!("A household can have at most {MOST_VIEWS} views.");
                return refuse(422, "too_many_views", words);
            }
            let id = change.new_id()?;
            change.run(
                "INSERT INTO view (id, name, cards) VALUES (?1->>'id', ?1->>'name', ?1->>'cards')",
                json!({"id": id, "name": body.name.trim(), "cards": body.cards}),
            )?;
            created(&view(change, id)?)
        }
        ViewsChange::UpdateView { view_id, body } => {
            if view(change, view_id)?.version != body.expected_version {
                return Err(stale("view"));
            }
            each_once(&body.cards)?;
            change.run(
                "UPDATE view SET name = ?1->>'name', cards = ?1->>'cards', version = version + 1
                 WHERE id = ?1->>'id'",
                json!({"id": view_id, "name": body.name.trim(), "cards": body.cards}),
            )?;
            ok(&view(change, view_id)?)
        }
        ViewsChange::RemoveView { view_id } => {
            view(change, view_id)?;
            change.run(
                "DELETE FROM view WHERE id = ?1->>'id'",
                json!({"id": view_id}),
            )?;
            nothing()
        }
        ViewsChange::ChooseDisplayView { display_id, body } => {
            displays::display(change, display_id)?;
            change.run(
                "DELETE FROM wall_view WHERE wall = ?1->>'wall'",
                json!({"wall": display_id}),
            )?;
            if let Some(id) = body.view_id {
                view(change, id)?;
                change.run(
                    "INSERT INTO wall_view (wall, view) VALUES (?1->>'wall', ?1->>'view')",
                    json!({"wall": display_id, "view": id}),
                )?;
            }
            ok(&displays::display(change, display_id)?)
        }
    };
    change.tell(Topic::Views, None);
    answer
}

/// The cards of the view that a parent chose for this wall, without those it may not see. `None` is the
/// standard wall.
pub fn cards(look: &Look, wall: &Caller) -> Result<Option<Vec<ViewCard>>, Fault> {
    let cards: Option<Vec<ViewCard>> = look.one(
        "SELECT cards AS json FROM view JOIN wall_view ON wall_view.view = view.id
         WHERE wall = ?1->>'wall'",
        json!({"wall": wall.id}),
    )?;
    let may = |card: &ViewCard| {
        let needs = match card.kind {
            CardKind::Today => "today",
            CardKind::Tvs => "tv",
            CardKind::Calendar => "calendar",
            CardKind::Meals => "meals",
            CardKind::Home => "home",
        };
        wall.scopes.iter().any(|scope| scope == needs)
    };
    Ok(cards.map(|cards| cards.into_iter().filter(may).collect()))
}

fn each_once(cards: &[ViewCard]) -> Result<(), Fault> {
    let twice = |(n, card): (usize, &ViewCard)| {
        let before = cards.iter().take(n);
        before.map(|card| card.kind).any(|kind| kind == card.kind)
    };
    if cards.iter().enumerate().any(twice) {
        return refuse(
            422,
            "repeated_card",
            "Each card can be in a view only once.",
        );
    }
    Ok(())
}

fn view(look: &Look, id: Uuid) -> Result<View, Fault> {
    views(look, Some(id))?.pop().ok_or_else(not_found)
}

/// One of them or all, by name.
fn views(look: &Look, only: Option<Uuid>) -> Result<Vec<View>, Fault> {
    look.rows(
        "SELECT json_object('id', id, 'name', name, 'cards', json(cards), 'version', version) AS json
         FROM view WHERE id = coalesce(?1->>'only', id) ORDER BY name COLLATE NOCASE, rowid",
        json!({"only": only}),
    )
}
