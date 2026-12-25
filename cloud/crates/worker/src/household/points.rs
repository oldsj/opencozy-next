//! Points. The rules decide (`rules::points`), and the tables hold them to it: what an entry says never
//! changes, a source is paid once, and no balance goes below zero.
//!
//! `moved` is the only way to points, for every area. The import has `bring`, by the same rules.
use super::{
    credentials::Caller,
    live::Topic,
    people, screen_time, thin, today,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, created, ok},
    fault::{Fault, must, not_found, refuse},
};
use api::{
    requests::{PointsChange, PointsRead},
    types::{History, HistoryEntry},
};
use rules::{
    Refusal,
    points::{Entry, Kind, Points},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::cmp::Reverse;
use uuid::Uuid;

/// The newest entries that a history shows.
const SHOWN: usize = 200;

pub const STEPS: &[&str] = &["
    CREATE TABLE balance (
        child TEXT PRIMARY KEY REFERENCES child (id),
        points INTEGER NOT NULL CHECK (points >= 0)
    ) STRICT;

    CREATE TABLE entry (
        number INTEGER PRIMARY KEY, -- their order
        id TEXT NOT NULL UNIQUE,
        child TEXT NOT NULL REFERENCES child (id),
        kind TEXT NOT NULL CHECK (kind IN ('award', 'reversal', 'spend', 'refund', 'correction')),
        points INTEGER NOT NULL CHECK (points <> 0),
        source TEXT NOT NULL, -- what it is for, such as a chore on one day
        undoes TEXT REFERENCES entry (id),
        title TEXT NOT NULL,
        reason TEXT,
        adult TEXT REFERENCES adult (id), -- who decided it
        at INTEGER NOT NULL,
        CHECK (kind = 'correction' OR (points > 0) = (kind IN ('award', 'refund'))),
        CHECK ((undoes IS NOT NULL) = (kind IN ('reversal', 'refund')))
    ) STRICT;
    CREATE INDEX entry_child ON entry (child, number);
    CREATE INDEX entry_source ON entry (source);
    CREATE UNIQUE INDEX entry_reversed_once ON entry (undoes) WHERE kind = 'reversal';

    CREATE TRIGGER entry_paid_once BEFORE INSERT ON entry WHEN NEW.kind = 'award' AND EXISTS (
        SELECT 1 FROM entry AS paid WHERE paid.source = NEW.source AND paid.kind = 'award'
            AND NOT EXISTS (SELECT 1 FROM entry AS back WHERE back.undoes = paid.id AND back.kind = 'reversal')
    ) BEGIN SELECT RAISE(ABORT, 'paid already'); END;
    CREATE TRIGGER entry_never_changes BEFORE UPDATE ON entry
        BEGIN SELECT RAISE(ABORT, 'entries never change'); END;
    CREATE TRIGGER entry_never_goes BEFORE DELETE ON entry
        BEGIN SELECT RAISE(ABORT, 'entries never go'); END;
    CREATE TRIGGER entry_counts AFTER INSERT ON entry BEGIN
        INSERT OR IGNORE INTO balance (child, points) VALUES (NEW.child, 0);
        UPDATE balance SET points = points + NEW.points WHERE child = NEW.child;
    END;
", "
    -- An old one keeps only its day, and later no words (`thin.rs`). Nothing else of it ever changes.
    ALTER TABLE entry ADD COLUMN day_only INTEGER NOT NULL DEFAULT 0 CHECK (day_only IN (0, 1)); -- `at` is noon in UTC on it
    DROP TRIGGER entry_never_changes;
    CREATE TRIGGER entry_never_changes BEFORE UPDATE ON entry
        WHEN (NEW.number, NEW.id, NEW.child, NEW.kind, NEW.points, NEW.source, NEW.undoes, NEW.adult)
                IS NOT (OLD.number, OLD.id, OLD.child, OLD.kind, OLD.points, OLD.source, OLD.undoes, OLD.adult)
            OR (NEW.at <> OLD.at AND NOT (NEW.day_only AND NOT OLD.day_only))
            OR NEW.day_only < OLD.day_only
            OR NEW.title NOT IN (OLD.title, '')
            OR (NEW.reason IS NOT NULL AND NEW.reason IS NOT OLD.reason)
        BEGIN SELECT RAISE(ABORT, 'entries never change'); END;
"];

/// An entry as it is stored: the rules' part, and the words for the history.
#[derive(Serialize, Deserialize)]
struct Row {
    id: Uuid,
    child: Uuid,
    #[serde(with = "KindName")]
    kind: Kind,
    points: i64,
    source: Uuid,
    undoes: Option<Uuid>,
    title: String,
    reason: Option<String>,
    adult: Option<Uuid>,
    at: i64,
}

#[derive(Serialize, Deserialize)]
#[serde(remote = "Kind", rename_all = "lowercase")]
pub enum KindName {
    Award,
    Reversal,
    Spend,
    Refund,
    Correction,
}

/// The entries with this ID or for this source, in their order.
fn rows(look: &Look, of: Uuid) -> Result<Vec<Row>, Fault> {
    look.rows(
        "SELECT json_object('id', id, 'child', child, 'kind', kind, 'points', points, 'source', source,
            'undoes', undoes, 'title', title, 'reason', reason, 'adult', adult, 'at', at) AS json
         FROM entry WHERE source = ?1->>'of' OR id = ?1->>'of' ORDER BY number",
        json!({"of": of}),
    )
}

/// What the history says about an entry.
#[derive(Clone, Copy)]
pub struct Note<'a> {
    pub title: &'a str,
    pub reason: Option<&'a str>,
    /// The parent who decided it.
    pub by: Option<Uuid>,
}

/// Runs `work` on this child's points for one source, and stores what it adds.
pub fn moved<T>(
    change: &Change,
    child: Uuid,
    source: Uuid,
    note: Note,
    work: impl FnOnce(&mut Points) -> Result<T, Fault>,
) -> Result<T, Fault> {
    stored(change, child, source, note, change.now.at.0, work)
}

/// An entry from the app that the family had before.
pub struct Old {
    pub id: Uuid,
    pub child: Uuid,
    pub kind: Kind,
    pub points: i64,
    pub source: Uuid,
    pub at: i64,
}

/// Stores it with its own ID and time. It has to be what the rules would make of it here.
pub fn bring(change: &Change, old: &Old, note: Note) -> Result<(), Fault> {
    let (id, source, amount) = (old.id, old.source, old.points);
    stored(change, old.child, source, note, old.at, |points| {
        match old.kind {
            Kind::Award => points.award(id, source, amount)?,
            Kind::Reversal => points.reverse(id, source)?,
            Kind::Spend => points.spend(id, source, amount.saturating_neg())?,
            Kind::Refund => points.refund(id, source, amount)?,
            Kind::Correction => points.correct(id, amount)?,
        }
        match points.entries.last() {
            Some(new) if new.points == amount => Ok(()),
            _ => refuse(422, "not_as_it_was", "It moves other points than it says."),
        }
    })
}

fn stored<T>(
    change: &Change,
    child: Uuid,
    source: Uuid,
    note: Note,
    at: i64,
    work: impl FnOnce(&mut Points) -> Result<T, Fault>,
) -> Result<T, Fault> {
    let entry = |row: Row| Entry {
        id: row.id,
        child: row.child,
        kind: row.kind,
        points: row.points,
        source: row.source,
        undoes: row.undoes,
    };
    let mut points = Points {
        child,
        balance: balance(change, child)?,
        entries: rows(change, source)?.into_iter().map(entry).collect(),
    };
    let before = points.entries.len();
    let done = work(&mut points)?;
    for new in points.entries.drain(before..) {
        let row = Row {
            id: new.id,
            child: new.child,
            kind: new.kind,
            points: new.points,
            source: new.source,
            undoes: new.undoes,
            title: note.title.into(),
            reason: note.reason.map(|reason| reason.trim().into()),
            adult: note.by,
            at,
        };
        change.run(
            "INSERT INTO entry (id, child, kind, points, source, undoes, title, reason, adult, at)
             VALUES (?1->>'id', ?1->>'child', ?1->>'kind', ?1->>'points', ?1->>'source', ?1->>'undoes',
                ?1->>'title', ?1->>'reason', ?1->>'adult', ?1->>'at')",
            serde_json::to_value(row)?,
        )?;
        change.tell(Topic::Today, Some(child));
    }
    Ok(done)
}

pub fn balance(look: &Look, child: Uuid) -> Result<i64, Fault> {
    let points: Option<i64> = look.one(
        "SELECT CAST(points AS TEXT) AS json FROM balance WHERE child = ?1->>'child'",
        json!({"child": child}),
    )?;
    Ok(points.unwrap_or(0))
}

/// What the child has earned since then, without what was taken back.
pub fn earned_since(look: &Look, child: Uuid, since: i64) -> Result<i64, Fault> {
    let points: Option<i64> = look.one(
        "SELECT CAST(coalesce(sum(points), 0) AS TEXT) AS json FROM entry
         WHERE child = ?1->>'child' AND kind = 'award' AND at >= ?1->>'since'
            AND NOT EXISTS (SELECT 1 FROM entry AS back WHERE back.undoes = entry.id)",
        json!({"child": child, "since": since}),
    )?;
    Ok(points.unwrap_or(0))
}

pub fn read(look: &Look, _: &Caller, wanted: PointsRead) -> Result<Answer, Fault> {
    let PointsRead::GetPointsHistory { child_id } = wanted;
    let mut entries = history(look, child_id, None)?;
    entries.extend(screen_time::history(look, child_id)?);
    entries.sort_by_key(|entry| Reverse(entry.at));
    entries.truncate(SHOWN);
    ok(&History {
        balance: balance(look, child_id)?,
        entries,
    })
}

pub fn change(change: &Change, caller: &Caller, wanted: PointsChange) -> Result<Answer, Fault> {
    let id = change.new_id()?;
    match wanted {
        PointsChange::ReversePoints { entry_id, body } => {
            let entry = rows(change, entry_id)?
                .into_iter()
                .find(|row| row.id == entry_id);
            let entry = entry.ok_or_else(not_found)?;
            if entry.kind != Kind::Award {
                let words = "Only points a child earned can be taken back.";
                return refuse(409, "not_an_award", words);
            }
            people::live_child(change, entry.child)?;
            let note = Note {
                title: &entry.title,
                reason: body.reason.as_deref(),
                by: caller.adult,
            };
            moved(change, entry.child, entry.source, note, |points| {
                // A chore is open again. Anything else only loses its points.
                match today::occurrence(change, entry.source)? {
                    Some(mut chore) => {
                        chore.undo(entry.id, id, points)?;
                        today::save(change, &chore)
                    }
                    // Not when a later one for the same is there: that chore's day is over for good (`thin.rs`).
                    None => match points.standing_award(entry.source) {
                        Some(award) if award.id == entry.id => {
                            Ok(points.reverse(id, entry.source)?)
                        }
                        _ => Err(Refusal::AlreadyUndone.into()),
                    },
                }
            })?;
            ok(&must(history(change, entry.child, Some(id))?.pop())?)
        }
        PointsChange::CorrectPoints { child_id, body } => {
            people::live_child(change, child_id)?;
            let note = Note {
                title: "Correction",
                reason: Some(&body.reason),
                by: caller.adult,
            };
            moved(change, child_id, id, note, |points| {
                Ok(points.correct(id, body.points)?)
            })?;
            created(&must(history(change, child_id, Some(id))?.pop())?)
        }
    }
}

/// One entry or the newest of them, newest first.
fn history(look: &Look, child: Uuid, only: Option<Uuid>) -> Result<Vec<HistoryEntry>, Fault> {
    look.rows(
        // The patch leaves out what is null, as the contract does.
        "SELECT json_patch('{}', json_object('id', entry.id,
            'at', iif(entry.day_only, NULL, strftime('%FT%TZ', entry.at, 'unixepoch')),
            'day', iif(entry.day_only, strftime('%F', entry.at, 'unixepoch'), NULL),
            'kind', CASE entry.kind WHEN 'award' THEN 'earned' WHEN 'reversal' THEN 'reversed'
                WHEN 'spend' THEN 'redeemed' WHEN 'refund' THEN 'refunded' ELSE 'corrected' END,
            'title', coalesce(nullif(entry.title, ''), ?1->>'no_title'), 'points', entry.points, 'reason', entry.reason, 'by', adult.name,
            'reverses', iif(entry.kind = 'reversal', entry.undoes, NULL), 'reversedBy', back.id)) AS json
         FROM entry LEFT JOIN adult ON adult.id = entry.adult
            LEFT JOIN entry AS back ON back.undoes = entry.id AND back.kind = 'reversal'
         WHERE entry.child = ?1->>'child' AND entry.id = coalesce(?1->>'only', entry.id)
         ORDER BY entry.number DESC LIMIT ?1->>'limit'",
        json!({"child": child, "only": only, "limit": SHOWN, "no_title": thin::NO_TITLE}),
    )
}
