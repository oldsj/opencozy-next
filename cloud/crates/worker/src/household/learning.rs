//! Points from learning apps. A parent links a child to an account in the app, and a rule says what an
//! activity is worth. The app only says what somebody did: it never names a child or an amount.
use super::{
    credentials::Caller,
    people,
    points::{self, Note},
    work::{Change, Look},
};
use crate::{
    answer::{Answer, created, nothing, ok},
    fault::{Fault, must, not_found, refuse, refused, stale},
};
use api::{
    requests::{LearningChange, LearningRead},
    types::{
        AwardRule, AwardRuleEdit, LearningActivity, LearningAward, LearningLink,
        ListAwardRulesAnswer, ListLearningLinksAnswer, NewLearningLink,
    },
};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

/// The app that a report without a `provider` comes from.
const PROVIDER: &str = "minecraft";

pub const STEPS: &[&str] = &["
    CREATE TABLE award_rule (
        id TEXT PRIMARY KEY,
        activity TEXT NOT NULL,
        points INTEGER NOT NULL CHECK (points > 0),
        daily_limit INTEGER NOT NULL,
        archived INTEGER NOT NULL DEFAULT 0, -- 1 if it is, for good
        version INTEGER NOT NULL DEFAULT 1
    ) STRICT;
    CREATE UNIQUE INDEX award_rule_activity ON award_rule (activity) WHERE NOT archived;

    -- The rules that a learning app's key may award with.
    CREATE TABLE key_rule (
        credential TEXT NOT NULL REFERENCES credential (id) ON DELETE CASCADE,
        rule TEXT NOT NULL REFERENCES award_rule (id),
        PRIMARY KEY (credential, rule)
    ) STRICT;

    CREATE TABLE learning_link (
        id TEXT PRIMARY KEY,
        child TEXT NOT NULL REFERENCES child (id),
        provider TEXT NOT NULL,
        account TEXT NOT NULL,
        at INTEGER NOT NULL,
        UNIQUE (provider, account)
    ) STRICT;

    -- What was paid, as it was then. It stays, so that no event is ever paid again.
    CREATE TABLE learning_award (
        id TEXT PRIMARY KEY, -- the source of its points
        event TEXT NOT NULL UNIQUE, -- the app's ID for what happened
        child TEXT NOT NULL REFERENCES child (id),
        rule TEXT NOT NULL REFERENCES award_rule (id),
        rule_version INTEGER NOT NULL,
        points INTEGER NOT NULL,
        day TEXT NOT NULL, -- the family's
        provider TEXT NOT NULL,
        account TEXT NOT NULL,
        activity TEXT NOT NULL
    ) STRICT;
    CREATE INDEX learning_award_day ON learning_award (child, rule, day);
"];

pub fn read(look: &Look, _: &Caller, wanted: LearningRead) -> Result<Answer, Fault> {
    match wanted {
        LearningRead::ListAwardRules { query } => {
            let mut rules = rules(look, None)?;
            rules.retain(|rule| !rule.archived || query.archived);
            ok(&ListAwardRulesAnswer { rules })
        }
        LearningRead::ListLearningLinks => ok(&ListLearningLinksAnswer {
            links: links(look, None)?,
        }),
    }
}

pub fn change(change: &Change, caller: &Caller, wanted: LearningChange) -> Result<Answer, Fault> {
    match wanted {
        LearningChange::CreateAwardRule { body } => {
            can_pay(body.points, body.daily_limit)?;
            free(change, &body.activity_key, None)?;
            let id = change.new_id()?;
            change.run(
                "INSERT INTO award_rule (id, activity, points, daily_limit)
                 VALUES (?1->>'id', ?1->>'activity', ?1->>'points', ?1->>'limit')",
                json!({
                    "id": id, "activity": body.activity_key, "points": body.points, "limit": body.daily_limit,
                }),
            )?;
            created(&rule(change, id)?)
        }
        LearningChange::UpdateAwardRule { rule_id, body } => edit(change, rule_id, &body),
        LearningChange::LinkLearner { body } => link(change, &body),
        LearningChange::UnlinkLearner { link_id } => {
            links(change, Some(link_id))?.pop().ok_or_else(not_found)?;
            change.run(
                "DELETE FROM learning_link WHERE id = ?1->>'id'",
                json!({"id": link_id}),
            )?;
            nothing()
        }
        LearningChange::AwardLearning { body } => award(change, caller, &body),
    }
}

fn edit(change: &Change, id: Uuid, new: &AwardRuleEdit) -> Result<Answer, Fault> {
    let before = rule(change, id)?;
    if before.archived {
        let words = "This rule was archived, so it can't be changed. Add a new rule instead.";
        return refuse(409, "rule_archived", words);
    }
    if before.version != new.expected_version {
        return Err(stale("rule"));
    }
    if !new.archived {
        can_pay(new.points, new.daily_limit)?;
        free(change, &new.activity_key, Some(id))?;
    }
    change.run(
        "UPDATE award_rule SET activity = ?1->>'activity', points = ?1->>'points',
            daily_limit = ?1->>'limit', archived = ?1->>'archived', version = version + 1
         WHERE id = ?1->>'id'",
        json!({
            "id": id, "activity": new.activity_key, "points": new.points, "limit": new.daily_limit,
            "archived": new.archived,
        }),
    )?;
    ok(&rule(change, id)?)
}

/// A rule that gives more at once than in a day never gives anything. The import brings such a one
/// along as it was, and it can still be archived.
fn can_pay(points: i64, daily_limit: i64) -> Result<(), Fault> {
    if points > daily_limit {
        let words = "The daily limit is lower than the points for one time, so this rule would never give any. Raise the limit or lower the points.";
        return refuse(422, "limit_too_low", words);
    }
    Ok(())
}

/// An activity has at most one live rule.
fn free(look: &Look, activity: &str, except: Option<Uuid>) -> Result<(), Fault> {
    if live_rule(look, activity)?.is_some_and(|rule| Some(rule.id) != except) {
        let words = "Another rule already gives points for this activity.";
        return refuse(409, "rule_exists", words);
    }
    Ok(())
}

fn link(change: &Change, new: &NewLearningLink) -> Result<Answer, Fault> {
    people::live_child(change, new.child_id)?;
    if linked(change, &new.provider, &new.external_id)?.is_some() {
        let words = "That account is already linked to a child. Unlink it first.";
        return refuse(409, "link_exists", words);
    }
    let id = change.new_id()?;
    change.run(
        "INSERT INTO learning_link (id, child, provider, account, at)
         VALUES (?1->>'id', ?1->>'child', ?1->>'provider', ?1->>'account', ?1->>'now')",
        json!({
            "id": id, "child": new.child_id, "provider": new.provider, "account": new.external_id,
            "now": change.now.at.0,
        }),
    )?;
    created(&must(links(change, Some(id))?.pop())?)
}

#[derive(Deserialize)]
struct Paid {
    id: Uuid,
    child: Uuid,
    rule: Uuid,
    rule_version: i64,
    points: i64,
    /// Whether it was for this account and activity, as far as an old one still knows (`thin.rs`).
    same: bool,
}

/// Pays what somebody did in a learning app, once for each event.
fn award(change: &Change, caller: &Caller, did: &LearningActivity) -> Result<Answer, Fault> {
    let provider = did.provider.as_deref().unwrap_or(PROVIDER);
    let may = |child: Uuid| {
        if caller.may_act_for(child) {
            return Ok(());
        }
        let words = "This key may not award points to that child.";
        refuse(403, "child_not_permitted", words)
    };
    let answer = |paid: &Paid| {
        Ok::<_, Fault>(LearningAward {
            id: paid.id,
            source_event_id: did.source_event_id,
            child_id: paid.child,
            activity_key: did.activity_key.clone(),
            points: paid.points,
            rule_version: paid.rule_version,
            balance: points::balance(change, paid.child)?,
        })
    };

    // Paid already. The link and the rule may have changed since, and the parents may have taken it back.
    if let Some(paid) = paid(change, provider, did)? {
        may(paid.child)?;
        may_use(change, caller, paid.rule)?;
        if !paid.same {
            let words = "This event was already awarded for another account or activity.";
            return refuse(409, "event_reused", words);
        }
        return ok(&answer(&paid)?);
    }

    let unknown = || {
        refused(
            404,
            "unknown_learner",
            "No child is linked to that account.",
        )
    };
    let child = linked(change, provider, &did.external_id)?.ok_or_else(unknown)?;
    may(child)?;
    people::live_child(change, child)?;
    let Some(rule) = live_rule(change, &did.activity_key)? else {
        let words = "No rule gives points for that activity.";
        return refuse(404, "unknown_activity", words);
    };
    may_use(change, caller, rule.id)?;
    let today = change.now.today();
    // What was taken back counts too, or an app could go on all day.
    let so_far: Option<i64> = change.one(
        "SELECT json(coalesce(sum(points), 0)) AS json FROM learning_award
         WHERE child = ?1->>'child' AND rule = ?1->>'rule' AND day = ?1->>'day'",
        json!({"child": child, "rule": rule.id, "day": today}),
    )?;
    if must(so_far)? + rule.points > rule.daily_limit {
        let words = "That activity has given all its points for today.";
        return refuse(409, "daily_limit_reached", words);
    }

    let id = change.new_id()?;
    change.run(
        "INSERT INTO learning_award (id, event, child, rule, rule_version, points, day, provider, account, activity)
         VALUES (?1->>'id', ?1->>'event', ?1->>'child', ?1->>'rule', ?1->>'version', ?1->>'points',
            ?1->>'day', ?1->>'provider', ?1->>'account', ?1->>'activity')",
        json!({
            "id": id, "event": did.source_event_id, "child": child, "rule": rule.id,
            "version": rule.version, "points": rule.points, "day": today, "provider": provider,
            "account": did.external_id, "activity": did.activity_key,
        }),
    )?;
    let note = Note {
        title: &rule.activity_key,
        reason: None,
        by: None,
    };
    let entry = change.new_id()?;
    // The source is our own ID: with the app's, it could name a chore.
    points::moved(change, child, id, note, |points| {
        Ok(points.award(entry, id, rule.points)?)
    })?;
    created(&answer(&Paid {
        id,
        child,
        rule: rule.id,
        rule_version: rule.version,
        points: rule.points,
        same: true,
    })?)
}

fn paid(look: &Look, provider: &str, did: &LearningActivity) -> Result<Option<Paid>, Fault> {
    look.one(
        "SELECT json_object('id', id, 'child', child, 'rule', rule, 'rule_version', rule_version,
            'points', points, 'same', json(iif(provider = ?1->>'provider' AND account IN (?1->>'account', '')
                AND activity IN (?1->>'activity', ''), 'true', 'false'))) AS json
         FROM learning_award WHERE event = ?1->>'event'",
        json!({
            "event": did.source_event_id, "provider": provider, "account": did.external_id,
            "activity": did.activity_key,
        }),
    )
}

fn may_use(look: &Look, caller: &Caller, rule: Uuid) -> Result<(), Fault> {
    if key_rules(look, caller.id)?.contains(&rule) {
        return Ok(());
    }
    let words = "This key may not award points for that activity.";
    refuse(403, "rule_not_permitted", words)
}

/// The rules that this key may award with.
pub fn key_rules(look: &Look, key: Uuid) -> Result<Vec<Uuid>, Fault> {
    look.rows(
        "SELECT json_quote(rule) AS json FROM key_rule WHERE credential = ?1->>'key' ORDER BY rowid",
        json!({"key": key}),
    )
}

/// Lets a new key award with these.
pub fn give_rules(change: &Change, key: Uuid, rules: &[Uuid]) -> Result<(), Fault> {
    for rule in rules {
        change.run(
            "INSERT INTO key_rule (credential, rule) VALUES (?1->>'key', ?1->>'rule')",
            json!({"key": key, "rule": rule}),
        )?;
    }
    Ok(())
}

pub fn is_live(look: &Look, rule: Uuid) -> Result<bool, Fault> {
    let found = rules(look, Some(rule))?.pop();
    Ok(found.is_some_and(|rule| !rule.archived))
}

fn rule(look: &Look, id: Uuid) -> Result<AwardRule, Fault> {
    rules(look, Some(id))?.pop().ok_or_else(not_found)
}

fn live_rule(look: &Look, activity: &str) -> Result<Option<AwardRule>, Fault> {
    let rules = rules(look, None)?;
    let mut live = rules.into_iter().filter(|rule| !rule.archived);
    Ok(live.find(|rule| rule.activity_key == activity))
}

/// One of them or all, by activity.
fn rules(look: &Look, only: Option<Uuid>) -> Result<Vec<AwardRule>, Fault> {
    look.rows(
        "SELECT json_object('id', id, 'activityKey', activity, 'points', points, 'dailyLimit', daily_limit,
            'archived', json(iif(archived, 'true', 'false')), 'version', version) AS json
         FROM award_rule WHERE id = coalesce(?1->>'only', id) ORDER BY activity, rowid",
        json!({"only": only}),
    )
}

/// The child with this account, also an archived one.
fn linked(look: &Look, provider: &str, account: &str) -> Result<Option<Uuid>, Fault> {
    look.one(
        "SELECT json_quote(child) AS json FROM learning_link
         WHERE provider = ?1->>'provider' AND account = ?1->>'account'",
        json!({"provider": provider, "account": account}),
    )
}

/// One link or all, without those of archived children.
fn links(look: &Look, only: Option<Uuid>) -> Result<Vec<LearningLink>, Fault> {
    look.rows(
        "SELECT json_object('id', learning_link.id, 'childId', child, 'provider', provider,
            'externalId', account, 'linkedAt', strftime('%FT%TZ', at, 'unixepoch')) AS json
         FROM learning_link JOIN child ON child.id = learning_link.child
         WHERE child.archived IS NULL AND learning_link.id = coalesce(?1->>'only', learning_link.id)
         ORDER BY provider, account",
        json!({"only": only}),
    )
}
