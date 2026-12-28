//! What has changed since a family moved here from the app they had before, for the way back to it. A parent
//! enters it there by hand.
use super::{
    bank, people, points, screen_time, tvs,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, ok},
    fault::{Fault, not_found},
};
use api::types::{
    Child, DoneHere, SinceSwitch, SinceSwitchChild, SinceSwitchChildRewardsItem, ThenAndNow,
};
use rules::{day, rewards::Screen};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

pub const STEPS: &[&str] = &["
    -- What each child brought along. Without a row they were added here, and without any the family began here.
    CREATE TABLE brought (
        child TEXT PRIMARY KEY REFERENCES child (id),
        points INTEGER NOT NULL,
        ipad INTEGER NOT NULL, -- seconds
        tv INTEGER NOT NULL
    ) STRICT;
"];

/// What is done is shown for this many days, and what still waits for a parent for good.
const DAYS: i64 = 7;

#[derive(Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Total {
    pub points: i64,
    /// Seconds.
    pub ipad: i64,
    pub tv: i64,
}

/// For the import, once everything is there.
pub fn remember(change: &Change, child: Uuid, total: Total) -> Result<(), Fault> {
    change.run(
        "INSERT INTO brought (child, points, ipad, tv)
         VALUES (?1->>'child', ?1->>'$.total.points', ?1->>'$.total.ipad', ?1->>'$.total.tv')",
        json!({"child": child, "total": total}),
    )
}

/// Whether this family came from another app.
pub fn moved(look: &Look) -> Result<bool, Fault> {
    let moved: Option<bool> = look.one("SELECT 'true' AS json FROM brought LIMIT 1", json!({}))?;
    Ok(moved.is_some())
}

/// What a child has. `owed` and `screen_time::started` are what these numbers leave out.
pub struct Have {
    /// What they came with, if they did.
    pub brought: Option<Total>,
    pub now: Total,
    /// Whether some of their time runs.
    pub running: bool,
}

pub fn have(look: &Look, child: &Child) -> Result<Have, Fault> {
    let brought = look.one(
        "SELECT json_object('points', points, 'ipad', ipad, 'tv', tv) AS json
         FROM brought WHERE child = ?1->>'child'",
        json!({"child": child.id}),
    )?;
    let left = |screen| Ok::<_, Fault>(bank::load(look, child.id, screen, &[])?.left());
    let mut running = false;
    let mut now = Total {
        points: points::balance(look, child.id)?,
        ipad: left(Screen::Ipad)?,
        tv: left(Screen::Tv)?,
    };
    if !child.archived {
        // What a TV has used so far isn't stored yet.
        let on_tv = tvs::of_child(look, child.id)?;
        now.tv = on_tv.seconds_remaining;
        running = on_tv.watching.is_some() || screen_time::runs(look, child.id)?;
    }
    Ok(Have {
        brought,
        now,
        running,
    })
}

pub fn read(look: &Look) -> Result<Answer, Fault> {
    if !moved(look)? {
        return Err(not_found());
    }
    let mut children = Vec::new();
    for child in people::children(look, None)? {
        let Have {
            brought,
            now,
            running,
        } = have(look, &child)?;
        let (done, rewards) = (done(look, child.id)?, rewards(look, child.id)?);
        let asks_for_time = asks_for_time(look, child.id)?;
        let waits = asks_for_time || !rewards.is_empty() || done.iter().any(|one| !one.paid);
        if child.archived && brought == Some(now) && !waits {
            continue;
        }
        let then = brought.unwrap_or_default();
        let both = |then, now| ThenAndNow { now, then };
        children.push(SinceSwitchChild {
            id: child.id,
            name: child.name,
            is_new: brought.is_none(),
            running,
            points: both(then.points, now.points),
            ipad_seconds: both(then.ipad, now.ipad),
            tv_seconds: both(then.tv, now.tv),
            done,
            rewards,
            asks_for_time,
        });
    }
    ok(&SinceSwitch {
        children,
        first_day: look.now.first_day,
    })
}

/// The points of rewards that weren't handed over yet, which are off the balance already, and those of finished chores
/// that wait for a parent, which aren't in it yet.
pub fn owed(look: &Look, child: Uuid) -> Result<(i64, i64), Fault> {
    let rewards = rewards(look, child)?;
    let done = done(look, child)?;
    let waiting = done.iter().filter(|one| !one.paid);
    Ok((
        rewards.iter().map(|one| one.cost).sum(),
        waiting.map(|one| one.points).sum(),
    ))
}

/// From the occurrence, which stays: its finish is thrown away after a while.
fn done(look: &Look, child: Uuid) -> Result<Vec<DoneHere>, Fault> {
    look.rows(
        "SELECT json_object('day', occurrence.day, 'title', coalesce(finish.title, task.title), 'kind', task.kind,
            'points', coalesce(finish.points, occurrence.points),
            'paid', json(iif(occurrence.state = 'done', 'true', 'false'))) AS json
         FROM occurrence JOIN task ON task.id = occurrence.task LEFT JOIN finish ON finish.id = occurrence.finish
         WHERE occurrence.child = ?1->>'child' AND occurrence.finish IS NOT NULL AND occurrence.day >= ?1->>'first'
            AND (occurrence.day > ?1->>'before' OR task.date IS NOT NULL OR occurrence.state = 'waiting')
         ORDER BY occurrence.day DESC, finish.at DESC, occurrence.rowid DESC",
        json!({
            "child": child, "first": look.now.first_day, "before": day::add_days(look.now.today(), -DAYS),
        }),
    )
}

fn asks_for_time(look: &Look, child: Uuid) -> Result<bool, Fault> {
    let asked: Option<bool> = look.one(
        "SELECT 'true' AS json FROM time_request WHERE child = ?1->>'child' AND answered IS NULL",
        json!({"child": child}),
    )?;
    Ok(asked.is_some())
}

fn rewards(look: &Look, child: Uuid) -> Result<Vec<SinceSwitchChildRewardsItem>, Fault> {
    look.rows(
        "SELECT json_object('title', title, 'cost', cost,
            'approved', json(iif(status = 'approved', 'true', 'false'))) AS json FROM redemption
         WHERE child = ?1->>'child' AND status IN ('pending', 'approved') ORDER BY at, rowid",
        json!({"child": child}),
    )
}
