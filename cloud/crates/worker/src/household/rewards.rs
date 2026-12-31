//! Rewards: what a child can spend points on, and what they asked for. The rules decide
//! (`rules::rewards`). Screen time goes to the child's bank (`bank.rs`) at once; anything else a child
//! asks for waits in the inbox.
use super::{
    bank,
    credentials::Caller,
    inbox::{Decision, not_a_time_request},
    live::Topic,
    people,
    points::{self, Note},
    push::{self, What},
    thin, tvs,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, created, nothing, ok},
    fault::{Fault, must, not_found, refuse, stale},
};
use api::{
    requests::{RewardsChange, RewardsRead},
    types::{
        self, DecisionState, InboxItem, ListRedemptionsAnswer, NewRewardKind, RedemptionRow,
        RedemptionStatus, RewardEditKind, Rewards, Target,
    },
};
use rules::{
    bank::Bank,
    points::Points,
    rewards::{self as rule, Redemption, Screen, ScreenTime, State},
};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

/// The most that a list of redemptions shows.
const SHOWN: usize = 200;

pub const STEPS: &[&str] = &["
    CREATE TABLE reward (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        cost INTEGER NOT NULL CHECK (cost > 0),
        target TEXT CHECK (target IN ('ipad', 'tv')), -- for screen time: which screen
        minutes INTEGER CHECK (minutes > 0),
        available INTEGER NOT NULL DEFAULT 1 CHECK (available IN (0, 1)), -- 0 while a parent hides it
        created INTEGER NOT NULL,
        archived INTEGER,
        version INTEGER NOT NULL DEFAULT 1,
        CHECK ((target IS NULL) = (minutes IS NULL))
    ) STRICT;

    -- A reward somebody asked for, as it was then.
    CREATE TABLE redemption (
        id TEXT PRIMARY KEY, -- also the source of its points, and the ID of the time it bought
        reward TEXT NOT NULL REFERENCES reward (id),
        child TEXT NOT NULL REFERENCES child (id),
        title TEXT NOT NULL,
        cost INTEGER NOT NULL CHECK (cost > 0),
        target TEXT CHECK (target IN ('ipad', 'tv')),
        minutes INTEGER CHECK (minutes > 0),
        status TEXT NOT NULL CHECK (status IN ('pending', 'approved', 'fulfilled', 'rejected', 'cancelled')),
        at INTEGER NOT NULL,
        fulfilled INTEGER,
        cancelled INTEGER,
        version INTEGER NOT NULL DEFAULT 1,
        CHECK ((target IS NULL) = (minutes IS NULL))
    ) STRICT;
    CREATE INDEX redemption_status ON redemption (status, at);
", "
    -- An old one keeps only its days, and later no title (`thin.rs`). Its times are noon in UTC on them.
    ALTER TABLE redemption ADD COLUMN day_only INTEGER NOT NULL DEFAULT 0 CHECK (day_only IN (0, 1));
"];

pub fn read(look: &Look, caller: &Caller, wanted: RewardsRead) -> Result<Answer, Fault> {
    match wanted {
        RewardsRead::ListRewards => ok(&Rewards {
            rewards: rewards(look, None)?,
        }),
        RewardsRead::ListRedemptions { query } => {
            let mut redemptions = shown(look, None, query.status)?;
            redemptions.retain(|one| caller.may_act_for(one.child.id));
            ok(&ListRedemptionsAnswer { redemptions })
        }
    }
}

pub fn change(change: &Change, caller: &Caller, wanted: RewardsChange) -> Result<Answer, Fault> {
    match wanted {
        RewardsChange::CreateReward { body } => {
            let time = body.kind == NewRewardKind::ScreenTime;
            let target = target(time, body.minutes, body.target, Target::Ipad)?;
            let id = change.new_id()?;
            change.run(
                "INSERT INTO reward (id, title, cost, target, minutes, created)
                 VALUES (?1->>'id', ?1->>'title', ?1->>'cost', ?1->>'target', ?1->>'minutes', ?1->>'now')",
                json!({
                    "id": id, "title": body.title.trim(), "cost": body.cost, "target": target, "minutes": body.minutes,
                    "now": change.now.at.0,
                }),
            )?;
            change.tell(Topic::Today, None);
            created(&reward(change, id)?)
        }
        RewardsChange::UpdateReward { reward_id, body } => {
            let before = reward(change, reward_id)?;
            if before.version != body.expected_version {
                return Err(stale("reward"));
            }
            let time = body.kind == RewardEditKind::ScreenTime;
            let kept = before.target.unwrap_or(Target::Ipad);
            let target = target(time, body.minutes, body.target, kept)?;
            change.run(
                "UPDATE reward SET title = ?1->>'title', cost = ?1->>'cost', target = ?1->>'target',
                    minutes = ?1->>'minutes', available = ?1->>'available', version = version + 1
                 WHERE id = ?1->>'id'",
                json!({
                    "id": reward_id, "title": body.title.trim(), "cost": body.cost, "target": target,
                    "minutes": body.minutes, "available": i64::from(body.available),
                }),
            )?;
            change.tell(Topic::Today, None);
            ok(&reward(change, reward_id)?)
        }
        RewardsChange::ArchiveReward { reward_id } => {
            reward(change, reward_id)?;
            change.run(
                "UPDATE reward SET archived = ?1->>'now' WHERE id = ?1->>'id'",
                json!({"id": reward_id, "now": change.now.at.0}),
            )?;
            change.tell(Topic::Today, None);
            nothing()
        }
        RewardsChange::RedeemReward { child_id, body } => {
            people::live_child(change, child_id)?;
            let reward = reward(change, body.reward_id)?;
            if body.expected_cost.is_some_and(|cost| cost != reward.cost) {
                let words = "This costs something else now. Look at the new price first.";
                return refuse(409, "price_changed", words);
            }
            created(&redeem(change, caller, child_id, &reward)?)
        }
        RewardsChange::FulfilRedemption {
            redemption_id,
            body,
        } => {
            let mut one = found(change, redemption_id, Some(body.expected_version))?;
            one.redemption.give()?;
            one.save(change)?;
            ok(&one.shown(change)?)
        }
        RewardsChange::CancelRedemption {
            redemption_id,
            body,
        } => {
            let mut one = found(change, redemption_id, Some(body.expected_version))?;
            let refund = change.new_id()?;
            one.moved(
                change,
                caller,
                body.reason.as_deref(),
                |it, points, bank| it.cancel(refund, points, bank).map(|_| ()),
            )?;
            one.save(change)?;
            ok(&one.shown(change)?)
        }
    }
}

/// Which screen a reward is for: `otherwise` when screen time names none, and none for anything else.
fn target(
    time: bool,
    minutes: Option<i64>,
    named: Option<Target>,
    otherwise: Target,
) -> Result<Option<Target>, Fault> {
    if time != minutes.is_some() {
        let words = "Give minutes for screen time, and none for other rewards.";
        return refuse(422, "minutes_mismatch", words);
    }
    if !time && named.is_some() {
        let words = "Only a screen-time reward is for the iPad or the TV.";
        return refuse(422, "target_mismatch", words);
    }
    Ok(time.then(|| named.unwrap_or(otherwise)))
}

fn time(target: Option<Target>, minutes: Option<i64>) -> Option<ScreenTime> {
    let screen = match target? {
        Target::Ipad => Screen::Ipad,
        Target::Tv => Screen::Tv,
    };
    Some(ScreenTime {
        screen,
        seconds: minutes? * 60,
    })
}

/// One of them or all, cheapest first, without the archived ones.
pub fn rewards(look: &Look, only: Option<Uuid>) -> Result<Vec<types::Reward>, Fault> {
    look.rows(
        // The patch leaves out what is null, as the contract does.
        "SELECT json_patch('{}', json_object('id', id, 'title', title, 'cost', cost,
            'kind', iif(target IS NULL, 'item', 'screen_time'), 'target', target, 'minutes', minutes,
            'available', json(iif(available, 'true', 'false')), 'version', version)) AS json
         FROM reward WHERE archived IS NULL AND id = coalesce(?1->>'only', id) ORDER BY cost, title, id",
        json!({"only": only}),
    )
}

fn reward(look: &Look, id: Uuid) -> Result<types::Reward, Fault> {
    rewards(look, Some(id))?.pop().ok_or_else(not_found)
}

fn redeem(
    change: &Change,
    caller: &Caller,
    child: Uuid,
    reward: &types::Reward,
) -> Result<types::Redemption, Fault> {
    let id = change.new_id()?;
    let asked = rule::Reward {
        id: reward.id,
        cost: reward.cost,
        available: reward.available,
        time: time(reward.target, reward.minutes),
    };
    let note = Note {
        title: &reward.title,
        reason: None,
        by: caller.adult,
    };
    let status = points::moved(change, child, id, note, |points| {
        let mut work = |bank: &mut Bank| {
            let done = rule::redeem(&asked, id, caller.by(), points, bank)?;
            let status = status(done.state);
            change.run(
                "INSERT INTO redemption (id, reward, child, title, cost, target, minutes, status, at, fulfilled)
                 VALUES (?1->>'id', ?1->>'reward', ?1->>'child', ?1->>'title', ?1->>'cost', ?1->>'target',
                    ?1->>'minutes', ?1->>'status', ?1->>'now', iif(?1->>'status' = 'fulfilled', ?1->>'now', NULL))",
                json!({
                    "id": id, "reward": reward.id, "child": child, "title": reward.title, "cost": done.cost,
                    "target": reward.target, "minutes": reward.minutes, "status": status, "now": change.now.at.0,
                }),
            )?;
            Ok(status)
        };
        match asked.time {
            Some(time) => bank::changed(change, child, time.screen, id, None, work),
            None => work(&mut Bank::default()),
        }
    })?;
    if status == RedemptionStatus::Pending {
        push::parents(change, What::Asked(id))?;
    }
    Ok(types::Redemption { id, status })
}

const fn status(state: State) -> RedemptionStatus {
    match state {
        State::Waiting => RedemptionStatus::Pending,
        State::Approved => RedemptionStatus::Approved,
        State::Rejected => RedemptionStatus::Rejected,
        State::Given => RedemptionStatus::Fulfilled,
        State::Canceled => RedemptionStatus::Cancelled,
    }
}

/// One that somebody asked for: the rules' part, and its title for the history.
struct Found {
    redemption: Redemption,
    title: String,
}

/// `expected`: the version that the parent's page showed.
fn found(look: &Look, id: Uuid, expected: Option<i64>) -> Result<Found, Fault> {
    #[derive(Deserialize)]
    struct Row {
        reward: Uuid,
        child: Uuid,
        title: String,
        cost: i64,
        target: Option<Target>,
        minutes: Option<i64>,
        status: RedemptionStatus,
        version: i64,
    }
    let row: Option<Row> = look.one(
        "SELECT json_object('reward', reward, 'child', child, 'title', title, 'cost', cost, 'target', target,
            'minutes', minutes, 'status', status, 'version', version) AS json
         FROM redemption WHERE id = ?1->>'id'",
        json!({"id": id}),
    )?;
    let row = row.ok_or_else(not_found)?;
    if expected.is_some_and(|expected| expected != row.version) {
        return Err(stale("reward"));
    }
    Ok(Found {
        redemption: Redemption {
            id,
            reward: row.reward,
            child: row.child,
            cost: row.cost,
            time: time(row.target, row.minutes),
            state: match row.status {
                RedemptionStatus::Pending => State::Waiting,
                RedemptionStatus::Approved => State::Approved,
                RedemptionStatus::Rejected => State::Rejected,
                RedemptionStatus::Fulfilled => State::Given,
                RedemptionStatus::Cancelled => State::Canceled,
            },
        },
        title: row.title,
    })
}

impl Found {
    /// Runs `work` on it with its child's points, and with their bank if it bought time.
    fn moved(
        &mut self,
        change: &Change,
        caller: &Caller,
        reason: Option<&str>,
        work: impl FnOnce(&mut Redemption, &mut Points, &mut Bank) -> Result<(), rules::Refusal>,
    ) -> Result<(), Fault> {
        let Self { redemption, title } = self;
        let (id, child) = (redemption.id, redemption.child);
        let note = Note {
            title,
            reason,
            by: caller.adult,
        };
        points::moved(change, child, id, note, |points| match redemption.time {
            Some(time) => bank::changed(change, child, time.screen, id, None, |bank| {
                Ok(work(redemption, points, bank)?)
            }),
            None => Ok(work(redemption, points, &mut Bank::default())?),
        })
    }

    fn save(&self, change: &Change) -> Result<(), Fault> {
        let Redemption {
            id, child, state, ..
        } = self.redemption;
        change.run(
            "UPDATE redemption SET status = ?1->>'status', version = version + 1,
                fulfilled = iif(?1->>'status' = 'fulfilled', ?1->>'now', fulfilled),
                cancelled = iif(?1->>'status' = 'cancelled', ?1->>'now', cancelled)
             WHERE id = ?1->>'id'",
            json!({"id": id, "status": status(state), "now": change.now.at.0}),
        )?;
        change.tell(Topic::Today, Some(child));
        Ok(())
    }

    fn shown(&self, look: &Look) -> Result<RedemptionRow, Fault> {
        must(shown(look, Some(self.redemption.id), None)?.pop())
    }
}

/// One of them, or the newest with this status, as parents see them.
fn shown(
    look: &Look,
    only: Option<Uuid>,
    status: Option<RedemptionStatus>,
) -> Result<Vec<RedemptionRow>, Fault> {
    look.rows(
        // The patch leaves out what is null, as the contract does.
        "SELECT json_patch('{}', json_object('id', redemption.id, 'title', coalesce(nullif(title, ''), ?1->>'no_title'), 'cost', cost, 'status', status,
            'child', json_object('id', child.id, 'name', child.name, 'color', child.color),
            'requestedAt', iif(redemption.day_only, NULL, strftime('%FT%TZ', at, 'unixepoch')),
            'fulfilledAt', iif(redemption.day_only, NULL, strftime('%FT%TZ', fulfilled, 'unixepoch')),
            'cancelledAt', iif(redemption.day_only, NULL, strftime('%FT%TZ', cancelled, 'unixepoch')),
            'day', iif(redemption.day_only, strftime('%F', coalesce(cancelled, fulfilled, at), 'unixepoch'), NULL),
            'minutes', minutes, 'target', target,
            'usedMinutes', iif(minutes IS NULL, NULL, (coalesce(?1->'used'->>credit.id, credit.used, 0) + 59) / 60),
            'refundedPoints', (SELECT coalesce(sum(points), 0) FROM entry WHERE source = redemption.id AND kind = 'refund'),
            'cancellable', json(iif(status = 'approved' OR (status = 'fulfilled' AND credit.id IS NOT NULL), 'true', 'false')),
            'version', redemption.version)) AS json
         FROM redemption JOIN child ON child.id = redemption.child
            LEFT JOIN credit ON credit.redemption = redemption.id
         WHERE redemption.id = coalesce(?1->>'only', redemption.id) AND status = coalesce(?1->>'status', status)
         ORDER BY at DESC, redemption.rowid DESC LIMIT ?1->>'limit'",
        json!({
            "only": only, "status": status, "limit": SHOWN, "no_title": thin::NO_TITLE, "used": tvs::used_now(look)?,
        }),
    )
}

/// What a child asked for and no parent has answered.
pub fn waiting(look: &Look) -> Result<Vec<InboxItem>, Fault> {
    look.rows(
        "SELECT json_object('id', redemption.id, 'title', title, 'kind', 'redemption', 'points', cost,
            'submittedAt', strftime('%FT%TZ', at, 'unixepoch'),
            'child', json_object('id', child.id, 'name', child.name, 'color', child.color)) AS json
         FROM redemption JOIN child ON child.id = redemption.child
         WHERE status = 'pending' AND child.archived IS NULL ORDER BY at, redemption.rowid",
        json!({}),
    )
}

/// A parent's answer to one of them. `None` if the item isn't one.
pub fn decide(
    change: &Change,
    caller: &Caller,
    item: Uuid,
    decision: &Decision,
) -> Result<Option<Answer>, Fault> {
    let mut one = match found(change, item, None) {
        Err(Fault::Refused(no)) if no.status == 404 => return Ok(None),
        found => found?,
    };
    let child = one.redemption.child;
    if !caller.may_act_for(child) {
        return Err(not_found());
    }
    people::live_child(change, child)?;
    let state = match decision {
        Decision::Yes => {
            one.redemption.approve()?;
            DecisionState::Approved
        }
        Decision::No { reason } => {
            let refund = change.new_id()?;
            one.moved(change, caller, reason.as_deref(), |it, points, _| {
                it.reject(refund, points)
            })?;
            DecisionState::Rejected
        }
        Decision::Time(_) => return Err(not_a_time_request()),
    };
    one.save(change)?;
    ok(&types::Decision { id: item, state }).map(Some)
}
