//! Dashboard views: the pages of the wall screens, each a list of cards. A view says nothing about what a
//! wall may see: that stays with its scopes.
//!
//! One with an owner is that parent's own. For every other parent it doesn't exist, and only the owner's own
//! screen shows it: whose that is, is looked up at each read.
use super::{
    credentials::{self, Caller},
    displays,
    live::Topic,
    people,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, created, nothing, ok},
    fault::{Fault, must, not_found, refuse, stale},
};
use api::{
    requests::{ViewsChange, ViewsRead},
    types::{CardKind, View, ViewCard, ViewList, WallPage},
};
use serde_json::json;
use uuid::Uuid;

/// Of the family's, and as many of each parent's own.
const MOST_VIEWS: usize = 20;

pub const STEPS: &[&str] = &[
    "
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
",
    "
    -- The parent whose own it is. Without one it is the family's.
    ALTER TABLE view ADD COLUMN owner TEXT REFERENCES adult (id);

    -- The pages of each wall screen. One without any shows the standard wall.
    CREATE TABLE wall_page (
        wall TEXT NOT NULL REFERENCES credential (id) ON DELETE CASCADE,
        place INTEGER NOT NULL,
        view TEXT NOT NULL REFERENCES view (id) ON DELETE CASCADE,
        PRIMARY KEY (wall, place),
        UNIQUE (wall, view)
    ) STRICT;
    CREATE INDEX wall_page_view ON wall_page (view);
    INSERT INTO wall_page (wall, place, view) SELECT wall, 0, view FROM wall_view;
    DROP TABLE wall_view;
",
];

pub fn read(look: &Look, caller: &Caller, wanted: ViewsRead) -> Result<Answer, Fault> {
    match wanted {
        ViewsRead::ListViews => ok(&ViewList {
            views: views(look, caller, None)?,
        }),
    }
}

pub fn change(change: &Change, caller: &Caller, wanted: ViewsChange) -> Result<Answer, Fault> {
    match wanted {
        ViewsChange::CreateView { body } => {
            let mine = body.mine == Some(true);
            let owner = if mine {
                Some(must(caller.adult)?)
            } else {
                None
            };
            check(change, &body.cards, mine)?;
            let there = views(change, caller, None)?;
            if there.iter().filter(|view| view.mine == mine).count() >= MOST_VIEWS {
                let words = format!(
                    "There can be at most {MOST_VIEWS} views for the family, and {MOST_VIEWS} only for you."
                );
                return refuse(422, "too_many_views", words);
            }
            let id = change.new_id()?;
            change.run(
                "INSERT INTO view (id, name, cards, owner)
                 VALUES (?1->>'id', ?1->>'name', ?1->>'cards', ?1->>'owner')",
                json!({"id": id, "name": body.name.trim(), "cards": body.cards, "owner": owner}),
            )?;
            tell(change, owner)?;
            created(&view(change, caller, id)?)
        }
        ViewsChange::UpdateView { view_id, body } => {
            let before = view(change, caller, view_id)?;
            if before.version != body.expected_version {
                return Err(stale("view"));
            }
            check(change, &body.cards, before.mine)?;
            change.run(
                "UPDATE view SET name = ?1->>'name', cards = ?1->>'cards', version = version + 1
                 WHERE id = ?1->>'id'",
                json!({"id": view_id, "name": body.name.trim(), "cards": body.cards}),
            )?;
            tell(change, caller.adult.filter(|_| before.mine))?;
            ok(&view(change, caller, view_id)?)
        }
        ViewsChange::RemoveView { view_id } => {
            let before = view(change, caller, view_id)?;
            change.run(
                "DELETE FROM view WHERE id = ?1->>'id'",
                json!({"id": view_id}),
            )?;
            tell(change, caller.adult.filter(|_| before.mine))?;
            nothing()
        }
        ViewsChange::ChooseDisplayViews { display_id, body } => {
            let display = displays::display(change, caller.adult, display_id)?;
            let owner = display.owner.map(|owner| owner.id);
            if owner.is_some() && owner != caller.adult {
                let words = "This is another parent's own display. Only they choose what it shows.";
                return refuse(422, "not_your_display", words);
            }
            for id in &body.view_ids {
                if view(change, caller, *id)?.mine && owner.is_none() {
                    let words = "A view that is only for you can only be on a display that is only for you.";
                    return refuse(422, "not_your_display", words);
                }
            }
            change.run(
                "DELETE FROM wall_page WHERE wall = ?1->>'wall'",
                json!({"wall": display_id}),
            )?;
            change.run(
                "INSERT INTO wall_page (wall, place, view)
                 SELECT ?1->>'wall', key, value FROM json_each(?1->'views')",
                json!({"wall": display_id, "views": body.view_ids}),
            )?;
            tell(change, owner)?;
            ok(&displays::display(change, caller.adult, display_id)?)
        }
    }
}

/// Everybody hears about what is the family's. Of a parent's own only they and their own screens do.
fn tell(change: &Change, owner: Option<Uuid>) -> Result<(), Fault> {
    match owner {
        None => change.tell(Topic::Views, None),
        Some(adult) => change.tell_only(Topic::Views, credentials::all_of(change, adult)?),
    }
    Ok(())
}

/// Their own ones, when they are no parent here any more.
pub fn remove_all_of(change: &Change, adult: Uuid) -> Result<(), Fault> {
    change.run(
        "DELETE FROM view WHERE owner = ?1->>'adult'",
        json!({"adult": adult}),
    )
}

/// The views that a parent chose for this wall, each without the cards it may not see and without those of
/// a child who is archived. `None` is the standard wall.
pub fn pages(look: &Look, wall: &Caller) -> Result<Option<Vec<WallPage>>, Fault> {
    let mut pages: Vec<WallPage> = look.rows(
        "SELECT json_patch(json_object('id', view.id, 'name', view.name, 'cards', json(view.cards)),
                           iif(view.owner IS NULL, '{}', '{\"mine\":true}')) AS json
         FROM wall_page JOIN view ON view.id = wall_page.view JOIN credential ON credential.id = wall_page.wall
         WHERE wall_page.wall = ?1->>'wall' AND (view.owner IS NULL OR view.owner = credential.owner)
         ORDER BY wall_page.place",
        json!({"wall": wall.id}),
    )?;
    if pages.is_empty() {
        return Ok(None);
    }
    let children = people::children(look, None)?;
    let is_here = |id| {
        children
            .iter()
            .any(|child| child.id == id && !child.archived)
    };
    let may = |card: &ViewCard| {
        let needs = match card.kind {
            CardKind::Today => "today",
            CardKind::Tvs => "tv",
            CardKind::Calendar => "calendar",
            CardKind::Meals => "meals",
            CardKind::Home | CardKind::House => "home",
            // No scope is about them. They are only in a parent's own view, and so only on their own screen.
            CardKind::Tasks | CardKind::Hours | CardKind::Training => return true,
        };
        wall.scopes.iter().any(|scope| scope == needs)
    };
    for page in &mut pages {
        page.cards
            .retain(|card| may(card) && card.child_id.is_none_or(is_here));
    }
    Ok(Some(pages))
}

/// Whether these cards can be together in a view.
pub fn check(look: &Look, cards: &[ViewCard], mine: bool) -> Result<(), Fault> {
    for card in cards {
        let fits = match card.kind {
            CardKind::Today => card.house_card_id.is_none(),
            CardKind::House => card.house_card_id.is_some() && card.child_id.is_none(),
            CardKind::Tasks | CardKind::Hours | CardKind::Training => mine && is_plain(card),
            CardKind::Tvs | CardKind::Calendar | CardKind::Meals | CardKind::Home => is_plain(card),
        };
        if !fits {
            return refuse(422, "wrong_card", "A card doesn't fit into this view.");
        }
        if let Some(id) = card.child_id {
            let child = people::children(look, Some(id))?.pop();
            if child.is_none_or(|child| child.archived) {
                let words = "A card is for a child who isn't here or is archived. Take it out.";
                return refuse(422, "no_such_child", words);
            }
        }
    }
    let twice = |(n, card): (usize, &ViewCard)| {
        let mut before = cards.iter().take(n);
        before.any(|before| is_same(before, card))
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

const fn is_plain(card: &ViewCard) -> bool {
    card.child_id.is_none() && card.house_card_id.is_none()
}

/// The day of all children has each child's in it.
fn is_same(one: &ViewCard, other: &ViewCard) -> bool {
    let all = one.kind == CardKind::Today && (one.child_id.is_none() || other.child_id.is_none());
    one.kind == other.kind
        && (all || (one.child_id, &one.house_card_id) == (other.child_id, &other.house_card_id))
}

/// Another parent's own one is as if it didn't exist.
fn view(look: &Look, caller: &Caller, id: Uuid) -> Result<View, Fault> {
    let view = views(look, caller, Some(id))?.pop();
    view.ok_or_else(not_found)
}

/// One of the family's and the caller's own, or all of them, by name.
fn views(look: &Look, caller: &Caller, only: Option<Uuid>) -> Result<Vec<View>, Fault> {
    look.rows(
        "SELECT json_object('id', id, 'name', name, 'cards', json(cards), 'version', version,
            'mine', json(iif(owner IS NULL, 'false', 'true'))) AS json
         FROM view WHERE id = coalesce(?1->>'only', id) AND (owner IS NULL OR owner = ?1->>'me')
         ORDER BY name COLLATE NOCASE, rowid",
        json!({"only": only, "me": caller.adult}),
    )
}
