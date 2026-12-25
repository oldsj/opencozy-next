//! Banked screen time, and the hours in which a child may use it. Every child has two banks, one for
//! iPads and one for TVs, and the rules decide about both (`rules::bank`).
//!
//! `changed` is the way to them from outside: a reward, a parent's gift, taking one back.
use super::{
    tvs,
    work::{Change, Look},
};
use crate::fault::{Fault, must};
use rules::{
    bank::{Bank, Credit},
    day::{AllowedHours, TimeOfDay, Window},
    rewards::Screen,
};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

pub const STEPS: &[&str] = &["
    -- Time from one gift or one reward.
    CREATE TABLE credit (
        id TEXT PRIMARY KEY,
        child TEXT NOT NULL REFERENCES child (id),
        screen TEXT NOT NULL CHECK (screen IN ('ipad', 'tv')),
        redemption TEXT UNIQUE REFERENCES redemption (id), -- the reward it was bought with
        adult TEXT REFERENCES adult (id), -- who gave it
        seconds INTEGER NOT NULL CHECK (seconds > 0),
        used INTEGER NOT NULL CHECK (used BETWEEN 0 AND seconds),
        closed INTEGER NOT NULL CHECK (closed IN (0, 1)), -- canceled or taken back
        created INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX credit_left ON credit (child, screen) WHERE closed = 0 AND used < seconds;

    -- Without a row a child may start their time whenever they like.
    CREATE TABLE hours (
        child TEXT PRIMARY KEY REFERENCES child (id),
        school_from TEXT NOT NULL, -- HH:MM
        school_to TEXT NOT NULL,
        weekend_from TEXT NOT NULL,
        weekend_to TEXT NOT NULL
    ) STRICT;
"];

/// Runs `work` on a child's bank for one screen and stores what it did. `credit` is the one that it is
/// about, new or not, and `by` the parent who gives what is new.
pub fn changed<T>(
    change: &Change,
    child: Uuid,
    screen: Screen,
    credit: Uuid,
    by: Option<Uuid>,
    work: impl FnOnce(&mut Bank) -> Result<T, Fault>,
) -> Result<T, Fault> {
    if screen == Screen::Tv {
        return tvs::bank_changed(change, child, credit, by, work); // a session may be using it
    }
    let mut bank = load(change, child, screen, &[credit])?;
    let done = work(&mut bank)?;
    save(change, child, screen, &bank, by)?;
    Ok(done)
}

/// The credits with something left, and `also` those that the rules need though they may have nothing left.
pub fn load(look: &Look, child: Uuid, screen: Screen, also: &[Uuid]) -> Result<Bank, Fault> {
    #[derive(Deserialize)]
    struct Row {
        id: Uuid,
        redemption: Option<Uuid>,
        seconds: i64,
        used: i64,
        closed: bool,
    }
    let rows: Vec<Row> = look.rows(
        "SELECT json_object('id', id, 'redemption', redemption, 'seconds', seconds, 'used', used,
            'closed', json(iif(closed, 'true', 'false'))) AS json
         FROM credit WHERE child = ?1->>'child' AND screen = ?1->>'screen' AND id IN (
            SELECT id FROM credit WHERE child = ?1->>'child' AND screen = ?1->>'screen' AND closed = 0 AND used < seconds
            UNION SELECT value FROM json_each(?1->'also')) ORDER BY created, rowid",
        json!({"child": child, "screen": name(screen), "also": also}),
    )?;
    let credit = |row: Row| Credit {
        id: row.id,
        redemption: row.redemption,
        seconds: row.seconds,
        used: row.used,
        closed: row.closed,
    };
    Ok(Bank {
        credits: rows.into_iter().map(credit).collect(),
    })
}

pub fn save(
    change: &Change,
    child: Uuid,
    screen: Screen,
    bank: &Bank,
    by: Option<Uuid>,
) -> Result<(), Fault> {
    for credit in &bank.credits {
        change.run(
            "INSERT INTO credit (id, child, screen, redemption, adult, seconds, used, closed, created)
             VALUES (?1->>'id', ?1->>'child', ?1->>'screen', ?1->>'redemption', ?1->>'adult', ?1->>'seconds',
                ?1->>'used', ?1->>'closed', ?1->>'now')
             ON CONFLICT (id) DO UPDATE SET used = excluded.used, closed = excluded.closed
                WHERE used <> excluded.used OR closed <> excluded.closed",
            json!({
                "id": credit.id, "child": child, "screen": name(screen), "redemption": credit.redemption, "adult": by,
                "seconds": credit.seconds, "used": credit.used, "closed": i64::from(credit.closed), "now": change.now.at.0,
            }),
        )?;
    }
    Ok(())
}

/// When a child may start their own time, on iPads and TVs. `None` is any time.
pub fn hours(look: &Look, child: Uuid) -> Result<Option<AllowedHours>, Fault> {
    let row: Option<[String; 4]> = look.one(
        "SELECT json_array(school_from, school_to, weekend_from, weekend_to) AS json
         FROM hours WHERE child = ?1->>'child'",
        json!({"child": child}),
    )?;
    let Some(row) = row else {
        return Ok(None);
    };
    let [school_from, school_to, weekend_from, weekend_to] =
        row.map(|text| TimeOfDay::parse(&text));
    let window = |from, to| {
        Ok::<_, Fault>(Window {
            from: must(from)?,
            to: must(to)?,
        })
    };
    let hours = AllowedHours::new(
        window(school_from, school_to)?,
        window(weekend_from, weekend_to)?,
    );
    must(hours.ok()).map(Some)
}

/// The contract's name for a screen, which is also ours.
pub const fn name(screen: Screen) -> &'static str {
    match screen {
        Screen::Ipad => "ipad",
        Screen::Tv => "tv",
    }
}
