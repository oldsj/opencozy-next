//! Home tiles: single values from the house, such as a temperature or a door, for the wall to show. A
//! parent allows each one. The house can't add any, and learns nothing about the others.
use super::{
    credentials::Caller,
    live::Topic,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, created, nothing, ok},
    fault::{Fault, not_found, refuse, stale},
};
use api::{
    requests::{TilesChange, TilesRead},
    types::{
        HomeTile, HomeTileKind, HomeTileReportResult, HomeTileReportValuesItem as Sent, HomeTiles,
    },
};
use serde_json::json;
use uuid::Uuid;

const MOST_TILES: usize = 24;
/// From this age on a value is shown as old. The house sends each at least every ten minutes.
const OLD_S: i64 = 30 * 60;

pub const STEPS: &[&str] = &["
    CREATE TABLE tile (
        id TEXT PRIMARY KEY,
        key TEXT NOT NULL UNIQUE, -- what the house calls it
        label TEXT NOT NULL,
        kind TEXT NOT NULL,
        value TEXT, -- the last one. There is no history
        at INTEGER,
        version INTEGER NOT NULL DEFAULT 1, -- of what a parent wrote, not of the value
        CHECK ((value IS NULL) = (at IS NULL))
    ) STRICT;
"];

pub fn read(look: &Look, _: &Caller, wanted: TilesRead) -> Result<Answer, Fault> {
    match wanted {
        TilesRead::ListHomeTiles => ok(&HomeTiles {
            server_time: look.time()?,
            tiles: tiles(look, None)?,
        }),
    }
}

pub fn change(change: &Change, _: &Caller, wanted: TilesChange) -> Result<Answer, Fault> {
    match wanted {
        TilesChange::AllowHomeTile { body } => {
            let tiles = tiles(change, None)?;
            if tiles.len() >= MOST_TILES {
                let words = format!("A household can have at most {MOST_TILES} tiles.");
                return refuse(422, "too_many_tiles", words);
            }
            free(&tiles, &body.key, None)?;
            let id = change.new_id()?;
            change.run(
                "INSERT INTO tile (id, key, label, kind)
                 VALUES (?1->>'id', ?1->>'key', ?1->>'label', ?1->>'kind')",
                json!({"id": id, "key": body.key, "label": body.label.trim(), "kind": body.kind}),
            )?;
            change.tell(Topic::Home, None);
            created(&tile(change, id)?)
        }
        TilesChange::UpdateHomeTile { tile_id, body } => {
            let before = tile(change, tile_id)?;
            if before.version != body.expected_version {
                return Err(stale("tile"));
            }
            free(&tiles(change, None)?, &body.key, Some(tile_id))?;
            // The value of another thing, or of another kind, isn't this tile's.
            let same = before.key == body.key && before.kind == body.kind;
            change.run(
                "UPDATE tile SET key = ?1->>'key', label = ?1->>'label', kind = ?1->>'kind',
                    value = iif(?1->>'same', value, NULL), at = iif(?1->>'same', at, NULL),
                    version = version + 1
                 WHERE id = ?1->>'id'",
                json!({
                    "id": tile_id, "key": body.key, "label": body.label.trim(), "kind": body.kind, "same": same,
                }),
            )?;
            change.tell(Topic::Home, None);
            ok(&tile(change, tile_id)?)
        }
        TilesChange::RemoveHomeTile { tile_id } => {
            tile(change, tile_id)?;
            change.run(
                "DELETE FROM tile WHERE id = ?1->>'id'",
                json!({"id": tile_id}),
            )?;
            change.tell(Topic::Home, None);
            nothing()
        }
        TilesChange::ReportHomeTiles { body } => ok(&HomeTileReportResult {
            ignored: report(change, &body.values)?,
        }),
    }
}

/// Keeps what fits a tile, and says which keys didn't.
fn report(change: &Change, sent: &[Sent]) -> Result<Vec<String>, Fault> {
    let twice = |(n, one): (usize, &Sent)| sent.iter().take(n).any(|other| other.key == one.key);
    if sent.iter().enumerate().any(twice) {
        return refuse(422, "repeated_key", "Send each key only once.");
    }
    let tiles = tiles(change, None)?;
    let now = change.time()?;
    let (mut ignored, mut news) = (Vec::new(), false);
    for Sent { key, value } in sent {
        let tile = tiles.iter().find(|tile| tile.key == *key);
        let Some(tile) = tile.filter(|tile| fits(tile.kind, value)) else {
            ignored.push(key.clone());
            continue;
        };
        news |= tile.value.as_ref() != Some(value) || tile.old_at.is_none_or(|old| old <= now);
        change.run(
            "UPDATE tile SET value = ?1->>'value', at = ?1->>'now' WHERE id = ?1->>'id'",
            json!({"id": tile.id, "value": value, "now": change.now.at.0}),
        )?;
    }
    if news {
        change.tell(Topic::Home, None);
    }
    Ok(ignored)
}

/// The contract's pattern is the same for all kinds.
fn fits(kind: HomeTileKind, value: &str) -> bool {
    let number = value.parse::<f64>().ok();
    match kind {
        HomeTileKind::Celsius | HomeTileKind::Fahrenheit => number.is_some(),
        HomeTileKind::Humidity => number.is_some_and(|number| (0.0..=100.0).contains(&number)),
        HomeTileKind::Door => matches!(value, "open" | "closed"),
        HomeTileKind::Appliance => matches!(value, "on" | "off"),
    }
}

fn free(tiles: &[HomeTile], key: &str, except: Option<Uuid>) -> Result<(), Fault> {
    let taken = |tile: &HomeTile| tile.key == key && Some(tile.id) != except;
    if tiles.iter().any(taken) {
        return refuse(409, "key_taken", "Another tile has that key.");
    }
    Ok(())
}

fn tile(look: &Look, id: Uuid) -> Result<HomeTile, Fault> {
    tiles(look, Some(id))?.pop().ok_or_else(not_found)
}

/// One of them or all, in the order they were added.
fn tiles(look: &Look, only: Option<Uuid>) -> Result<Vec<HomeTile>, Fault> {
    look.rows(
        // `json_patch` leaves out what is null.
        "SELECT json_patch('{}', json_object('id', id, 'key', key, 'label', label, 'kind', kind,
            'value', value, 'at', strftime('%FT%TZ', at, 'unixepoch'),
            'oldAt', strftime('%FT%TZ', at + ?1->>'old', 'unixepoch'), 'version', version)) AS json
         FROM tile WHERE id = coalesce(?1->>'only', id) ORDER BY rowid",
        json!({"only": only, "old": OLD_S}),
    )
}
