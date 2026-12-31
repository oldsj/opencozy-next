//! Moving a family over from the app it had before. The file is described in README.md, "The import". It goes
//! into a household that has its children and nothing else, and all of it is kept or nothing.
//!
//! An area with something to bring along gets a kind of line here, and its tables go into `FILLED`.
use super::{
    Household, adults, bank,
    chores::Kind as TaskKind,
    live::Topic,
    people,
    points::{self, KindName, Note},
    restore, since_switch, tvs, views, web_filter,
    work::Change,
};
use crate::{
    answer::{Answer, ok},
    door,
    fault::{Fault, refuse, refused},
    runtime,
};
use api::types::{MealSlot, OpenHours, RoutineStepsItem as Step, Target, ViewCard, WebFilterEdit};
use jiff::{Timestamp, civil::Date};
use rules::{
    Moment,
    bank::MAX_CREDIT,
    day::{self, AllowedHours, TimeOfDay, Window},
    points::Kind,
    rewards::Screen,
};
use serde::Deserialize;
use serde_json::json;
use std::{
    collections::{BTreeMap, HashMap},
    num::NonZeroU32,
};
use uuid::Uuid;
use worker::Request;

const FORMAT: u32 = 1;
/// All of it is in memory at once, because a change can't wait for the rest to arrive.
const LARGEST: usize = 16 << 20;
/// What it fills. With a row in one of them the family has begun here, and it is too late.
const FILLED: &[&str] = &[
    "task",
    "occurrence",
    "entry",
    "reward",
    "redemption",
    "credit",
    "hours",
    "lock_message",
    "blocked_site",
    "award_rule",
    "learning_link",
    "learning_award",
    "recipe",
    "meal",
    "tv",
    "view",
    "brought",
];

#[derive(Deserialize)]
#[serde(
    rename_all = "camelCase",
    rename_all_fields = "camelCase",
    deny_unknown_fields
)]
enum Line {
    /// The first one.
    Move {
        format: u32,
    },
    /// Who decided something there. Their address leads to who they are here.
    Parent {
        id: String,
        email: String,
    },
    /// What a locked iPad says.
    LockMessage(String),
    BlockedSites(WebFilterEdit),
    /// One of the household's, as they were there.
    Child {
        id: Uuid,
        created: Timestamp,
        archived: Option<Timestamp>,
    },
    Hours {
        child: Uuid,
        school_nights: [String; 2],
        weekends: [String; 2],
    },
    Reward {
        id: Uuid,
        title: String,
        cost: i64,
        target: Option<Target>,
        minutes: Option<i64>,
        created: Timestamp,
        archived: Option<Timestamp>,
        version: i64,
    },
    /// One that was handed over or canceled.
    Redemption {
        id: Uuid,
        reward: Uuid,
        child: Uuid,
        title: String,
        cost: i64,
        target: Option<Target>,
        minutes: Option<i64>,
        at: Timestamp,
        fulfilled: Option<Timestamp>,
        cancelled: Option<Timestamp>,
        version: i64,
    },
    Task {
        id: Uuid,
        kind: TaskKind,
        child: Uuid,
        title: String,
        points: i64,
        days: u8,
        date: Option<Date>,
        steps: Vec<Step>,
        created: Timestamp,
        archived: Option<Timestamp>,
        version: i64,
    },
    /// A chore or routine on one day. Whether it is done follows from its points.
    Day {
        task: Uuid,
        day: Date,
        child: Uuid,
        points: i64,
        ticked: Vec<Uuid>,
        reason: Option<String>,
        finishes: Vec<Finish>,
    },
    /// What an activity in a learning app is worth.
    AwardRule {
        id: Uuid,
        activity: String,
        points: i64,
        daily_limit: i64,
        archived: bool,
        version: i64,
    },
    LearningLink {
        child: Uuid,
        provider: String,
        account: String,
        at: Timestamp,
    },
    /// What was paid for something a child did in a learning app, also if it was taken back.
    LearningAward {
        id: Uuid,
        /// The app's ID for it, written as the contract does. So it isn't paid again when it is sent again.
        event: Uuid,
        child: Uuid,
        rule: Uuid,
        rule_version: i64,
        points: i64,
        day: Date,
        provider: String,
        account: String,
        activity: String,
    },
    /// A change of a child's points, oldest first.
    Entry {
        id: Uuid,
        child: Uuid,
        #[serde(with = "KindName")]
        kind: Kind,
        points: i64,
        #[serde(rename = "for")]
        source: Source,
        title: String,
        by: Option<String>,
        at: Timestamp,
    },
    /// Banked time.
    Time {
        child: Uuid,
        screen: Target,
        seconds: i64,
    },
    Recipe {
        id: Uuid,
        title: String,
        servings: i64,
        ingredients: Vec<String>,
        steps: Vec<String>,
        archived: bool,
        version: i64,
    },
    Meal {
        id: Uuid,
        date: Date,
        slot: MealSlot,
        recipe: Uuid,
        version: i64,
    },
    Tv {
        id: Uuid,
        /// The house calls it `tv-` and this.
        number: NonZeroU32,
        name: String,
        room: Option<String>,
        hours: Option<OpenHours>,
        created: Timestamp,
    },
    View {
        id: Uuid,
        name: String,
        cards: Vec<ViewCard>,
        version: i64,
    },
    /// The last one: what every child has to have in the end.
    Totals(Vec<Total>),
}

/// A time somebody finished it, and a parent's answer. If that was a yes, it has the ID of the points.
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Finish {
    id: Uuid,
    title: String,
    points: i64,
    at: Timestamp,
    approved: bool,
    decided: Timestamp,
    by: Option<String>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
enum Source {
    Day { task: Uuid, day: Date },
    Redemption(Uuid),
    LearningAward(Uuid),
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Total {
    child: Uuid,
    points: i64,
    /// Seconds.
    ipad: i64,
    tv: i64,
}

/// `keep`: whether it stays. Otherwise it only says how it would have gone.
pub async fn import(
    household: &Household,
    request: &mut Request,
    keep: bool,
) -> Result<Answer, Fault> {
    let home = restore::home(household, people::id(&household.store)?).await?;
    if home.is_none_or(|home| home.started) {
        let words = "This family uses this server already. Nothing was kept.";
        return refuse(409, "started", words);
    }
    let Some(file) = runtime::read(request.stream()?, LARGEST).await? else {
        let words = "It is larger than 16 MB. Nothing was kept.";
        return refuse(413, "too_large", words);
    };
    let now = household.now()?;
    let mut tried = None;
    let kept = household.change(&now, |change| {
        let report = Import::new(change).all(&file)?;
        if keep {
            return Ok(report);
        }
        tried = Some(report);
        refuse(409, "only_tried", "Nothing was kept.") // so it is all undone
    });
    household.settle().await;
    let Report { lines, by_nobody } = match tried {
        Some(report) => report,
        None => kept?,
    };
    ok(&json!({
        "match": true, "kept": keep, "lines": lines, "byNobodyHere": by_nobody,
    }))
}

/// Counts, and nothing that would say whose.
#[derive(Default)]
struct Report {
    lines: BTreeMap<&'static str, u64>,
    by_nobody: u64,
}

struct Import<'a> {
    change: &'a Change<'a>,
    parents: HashMap<String, Option<Uuid>>,
    report: Report,
}

impl<'a> Import<'a> {
    fn new(change: &'a Change<'a>) -> Self {
        Self {
            change,
            parents: HashMap::new(),
            report: Report::default(),
        }
    }

    fn all(mut self, file: &[u8]) -> Result<Report, Fault> {
        for table in FILLED {
            let one = format!("SELECT 'true' AS json FROM {table} LIMIT 1");
            if self.change.one::<bool>(&one, json!({}))?.is_some() {
                let words = "This family has begun here already. Nothing was kept.";
                return refuse(409, "not_empty", words);
            }
        }
        let mut totals = None;
        let lines = file.strip_suffix(b"\n").unwrap_or(file);
        for (at, line) in lines.split(|byte| *byte == b'\n').enumerate() {
            // The error would quote it.
            let line = serde_json::from_slice(line).map_err(|_| Fault::Broken);
            let done = line.and_then(|line| match line {
                Line::Move { format: FORMAT } if at == 0 => Ok(()),
                _ if at == 0 || totals.is_some() => Err(Fault::Broken),
                Line::Totals(all) => {
                    totals = Some(all);
                    Ok(())
                }
                line => self.line(line),
            });
            done.map_err(|fault| on_line(at + 1, fault))?;
        }
        let Some(totals) = totals else {
            let words = "It ends before its totals: some of it is missing. Nothing was kept.";
            return refuse(422, "cut_off", words);
        };
        self.settle_days()?;
        self.nothing_is_loose()?;
        self.compare(totals)?;
        // What was done before the move was paid there, if at all.
        let first_day = day::add_days(self.change.now.today(), 1);
        self.change.run(
            "UPDATE household SET first_day = ?1->>'day'",
            json!({"day": first_day}),
        )?;
        self.change.tell(Topic::Children, None);
        self.change.tell(Topic::Today, None);
        Ok(self.report)
    }

    fn line(&mut self, line: Line) -> Result<(), Fault> {
        let kind = match line {
            Line::Move { .. } | Line::Totals(_) => return Err(Fault::Broken),
            Line::Parent { id, email } => {
                let address = door::plain_address(&email);
                let there = adults::addresses(self.change)?;
                let here = there.into_iter().find(|(_, email)| *email == address);
                self.parents.insert(id, here.map(|(id, _)| id));
                "parent"
            }
            Line::LockMessage(words) => {
                self.change.run(
                    "INSERT INTO lock_message (one, words) VALUES (1, ?1->>'words')",
                    json!({"words": words}),
                )?;
                "lockMessage"
            }
            Line::BlockedSites(sites) => {
                web_filter::set(self.change, &sites).map_err(|fault| match fault {
                    // Its own words have the name.
                    Fault::Refused(why) => refused(
                        422,
                        why.code,
                        "A blocked website isn't one, or is on both lists.",
                    ),
                    Fault::Broken => Fault::Broken,
                })?;
                "blockedSites"
            }
            Line::Child {
                id,
                created,
                archived,
            } => {
                let known: Vec<bool> = self.change.returning(
                    "UPDATE child SET created = ?1->>'created', archived = ?1->>'archived' WHERE id = ?1->>'id'
                     RETURNING 'true' AS json",
                    json!({"id": id, "created": self.past(created)?, "archived": self.passed(archived)?}),
                )?;
                if known.is_empty() {
                    return refuse(422, "unknown_child", "This child isn't in the household.");
                }
                "child"
            }
            Line::Hours {
                child,
                school_nights: [school_from, school_to],
                weekends: [weekend_from, weekend_to],
            } => {
                let window = |from: &str, to: &str| {
                    let (from, to) = (TimeOfDay::parse(from), TimeOfDay::parse(to));
                    from.zip(to).map(|(from, to)| Window { from, to })
                };
                let school = window(&school_from, &school_to).ok_or(Fault::Broken)?;
                let weekend = window(&weekend_from, &weekend_to).ok_or(Fault::Broken)?;
                AllowedHours::new(school, weekend)?;
                self.change.run(
                    "INSERT INTO hours (child, school_from, school_to, weekend_from, weekend_to)
                     VALUES (?1->>'child', ?1->>'school_from', ?1->>'school_to', ?1->>'weekend_from', ?1->>'weekend_to')",
                    json!({
                        "child": child, "school_from": school_from, "school_to": school_to,
                        "weekend_from": weekend_from, "weekend_to": weekend_to,
                    }),
                )?;
                "hours"
            }
            Line::Reward {
                id,
                title,
                cost,
                target,
                minutes,
                created,
                archived,
                version,
            } => {
                self.change.run(
                    "INSERT INTO reward (id, title, cost, target, minutes, created, archived, version)
                     VALUES (?1->>'id', ?1->>'title', ?1->>'cost', ?1->>'target', ?1->>'minutes', ?1->>'created',
                        ?1->>'archived', ?1->>'version')",
                    json!({
                        "id": id, "title": title, "cost": cost, "target": target, "minutes": minutes,
                        "created": self.past(created)?, "archived": self.passed(archived)?, "version": version,
                    }),
                )?;
                "reward"
            }
            Line::Redemption {
                id,
                reward,
                child,
                title,
                cost,
                target,
                minutes,
                at,
                fulfilled,
                cancelled,
                version,
            } => {
                let status = match (fulfilled, cancelled) {
                    (_, Some(_)) => "cancelled",
                    (Some(_), None) => "fulfilled",
                    // Nothing that waits for somebody comes along.
                    (None, None) => return Err(Fault::Broken),
                };
                self.change.run(
                    "INSERT INTO redemption (id, reward, child, title, cost, target, minutes, status, at, fulfilled, cancelled, version)
                     VALUES (?1->>'id', ?1->>'reward', ?1->>'child', ?1->>'title', ?1->>'cost', ?1->>'target', ?1->>'minutes',
                        ?1->>'status', ?1->>'at', ?1->>'fulfilled', ?1->>'cancelled', ?1->>'version')",
                    json!({
                        "id": id, "reward": reward, "child": child, "title": title, "cost": cost, "target": target,
                        "minutes": minutes, "status": status, "at": self.past(at)?, "fulfilled": self.passed(fulfilled)?,
                        "cancelled": self.passed(cancelled)?, "version": version,
                    }),
                )?;
                "redemption"
            }
            Line::Task {
                id,
                kind,
                child,
                title,
                points,
                days,
                date,
                steps,
                created,
                archived,
                version,
            } => {
                let created = self.past(created)?;
                self.change.run(
                    "INSERT INTO task (id, kind, child, title, points, days, date, since, steps, created, archived, version)
                     VALUES (?1->>'id', ?1->>'kind', ?1->>'child', ?1->>'title', ?1->>'points', ?1->>'days', ?1->>'date',
                        ?1->>'since', ?1->>'steps', ?1->>'created', ?1->>'archived', ?1->>'version')",
                    json!({
                        "id": id, "kind": kind, "child": child, "title": title, "points": points, "days": days, "date": date,
                        "since": day::date_of(Moment(created), &self.change.now.zone), "steps": steps, "created": created,
                        "archived": self.passed(archived)?, "version": version,
                    }),
                )?;
                "task"
            }
            Line::Day {
                task,
                day,
                child,
                points,
                ticked,
                reason,
                finishes,
            } => {
                let id = day::occurrence_id(task, day);
                self.change.run(
                    "INSERT INTO occurrence (id, task, child, day, points, state, ticked, reason)
                     VALUES (?1->>'id', ?1->>'task', ?1->>'child', ?1->>'day', ?1->>'points', 'open', ?1->>'ticked', ?1->>'reason')",
                    json!({"id": id, "task": task, "child": child, "day": day, "points": points, "ticked": ticked, "reason": reason}),
                )?;
                for finish in finishes {
                    self.finish(id, child, finish)?;
                }
                "day"
            }
            Line::AwardRule {
                id,
                activity,
                points,
                daily_limit,
                archived,
                version,
            } => {
                self.change.run(
                    "INSERT INTO award_rule (id, activity, points, daily_limit, archived, version)
                     VALUES (?1->>'id', ?1->>'activity', ?1->>'points', ?1->>'limit', ?1->>'archived', ?1->>'version')",
                    json!({
                        "id": id, "activity": activity, "points": points, "limit": daily_limit, "archived": archived,
                        "version": version,
                    }),
                )?;
                "awardRule"
            }
            Line::LearningLink {
                child,
                provider,
                account,
                at,
            } => {
                self.change.run(
                    "INSERT INTO learning_link (id, child, provider, account, at)
                     VALUES (?1->>'id', ?1->>'child', ?1->>'provider', ?1->>'account', ?1->>'at')",
                    json!({
                        "id": self.change.new_id()?, "child": child, "provider": provider, "account": account,
                        "at": self.past(at)?,
                    }),
                )?;
                "learningLink"
            }
            Line::LearningAward {
                id,
                event,
                child,
                rule,
                rule_version,
                points,
                day,
                provider,
                account,
                activity,
            } => {
                self.change.run(
                    "INSERT INTO learning_award (id, event, child, rule, rule_version, points, day, provider, account, activity)
                     VALUES (?1->>'id', ?1->>'event', ?1->>'child', ?1->>'rule', ?1->>'version', ?1->>'points', ?1->>'day',
                        ?1->>'provider', ?1->>'account', ?1->>'activity')",
                    json!({
                        "id": id, "event": event, "child": child, "rule": rule, "version": rule_version, "points": points,
                        "day": day, "provider": provider, "account": account, "activity": activity,
                    }),
                )?;
                "learningAward"
            }
            Line::Entry {
                id,
                child,
                kind,
                points,
                source,
                title,
                by,
                at,
            } => {
                let source = match source {
                    Source::Day { task, day } => day::occurrence_id(task, day),
                    Source::Redemption(id) | Source::LearningAward(id) => id,
                };
                let note = Note {
                    title: &title,
                    reason: None,
                    by: self.parent(by)?,
                };
                let entry = points::Old {
                    id,
                    child,
                    kind,
                    points,
                    source,
                    at: self.past(at)?,
                };
                points::bring(self.change, &entry, note)?;
                "entry"
            }
            Line::Time {
                child,
                screen,
                mut seconds,
            } => {
                let screen = match screen {
                    Target::Ipad => Screen::Ipad,
                    Target::Tv => Screen::Tv,
                };
                // One credit holds a day at most.
                while seconds > 0 {
                    let id = self.change.new_id()?;
                    let some = seconds.min(MAX_CREDIT);
                    bank::changed(self.change, child, screen, id, None, |bank| {
                        Ok(bank.add(id, None, some)?)
                    })?;
                    seconds -= some;
                }
                "time"
            }
            Line::Recipe {
                id,
                title,
                servings,
                ingredients,
                steps,
                archived,
                version,
            } => {
                self.change.run(
                    "INSERT INTO recipe (id, title, servings, ingredients, steps, archived, version)
                     VALUES (?1->>'id', ?1->>'title', ?1->>'servings', ?1->>'ingredients', ?1->>'steps', ?1->>'archived',
                        ?1->>'version')",
                    json!({
                        "id": id, "title": title, "servings": servings, "ingredients": ingredients, "steps": steps,
                        "archived": archived, "version": version,
                    }),
                )?;
                "recipe"
            }
            Line::Meal {
                id,
                date,
                slot,
                recipe,
                version,
            } => {
                self.change.run(
                    "INSERT INTO meal (id, date, slot, recipe, version)
                     VALUES (?1->>'id', ?1->>'date', ?1->>'slot', ?1->>'recipe', ?1->>'version')",
                    json!({"id": id, "date": date, "slot": slot, "recipe": recipe, "version": version}),
                )?;
                "meal"
            }
            Line::Tv {
                id,
                number,
                name,
                room,
                hours,
                created,
            } => {
                tvs::open_hours(hours.as_ref())?;
                self.change.run(
                    "INSERT INTO tv (id, number, name, room, open_hours, created)
                     VALUES (?1->>'id', ?1->>'number', ?1->>'name', ?1->>'room', ?1->>'hours', ?1->>'created')",
                    json!({
                        "id": id, "number": number, "name": name, "room": room, "hours": hours, "created": self.past(created)?,
                    }),
                )?;
                "tv"
            }
            Line::View {
                id,
                name,
                cards,
                version,
            } => {
                views::check(self.change, &cards, false)?;
                self.change.run(
                    "INSERT INTO view (id, name, cards, version) VALUES (?1->>'id', ?1->>'name', ?1->>'cards', ?1->>'version')",
                    json!({"id": id, "name": name, "cards": cards, "version": version}),
                )?;
                "view"
            }
        };
        *self.report.lines.entry(kind).or_default() += 1;
        Ok(())
    }

    fn finish(&mut self, occurrence: Uuid, child: Uuid, finish: Finish) -> Result<(), Fault> {
        self.change.run(
            "INSERT INTO finish (id, occurrence, child, title, points, at, approved, decided, adult)
             VALUES (?1->>'id', ?1->>'occurrence', ?1->>'child', ?1->>'title', ?1->>'points', ?1->>'at',
                ?1->>'approved', ?1->>'decided', ?1->>'adult')",
            json!({
                "id": finish.id, "occurrence": occurrence, "child": child, "title": finish.title, "points": finish.points,
                "at": self.past(finish.at)?, "approved": i64::from(finish.approved), "decided": self.past(finish.decided)?,
                "adult": self.parent(finish.by)?,
            }),
        )
    }

    /// Who that is here. Somebody who isn't a parent here any more is left out, and counted.
    fn parent(&mut self, by: Option<String>) -> Result<Option<Uuid>, Fault> {
        let Some(by) = by else {
            return Ok(None);
        };
        let here = *self.parents.get(&by).ok_or(Fault::Broken)?;
        self.report.by_nobody += u64::from(here.is_none());
        Ok(here)
    }

    /// Whole seconds, and none that are still to come: nothing that runs comes along.
    fn past(&self, at: Timestamp) -> Result<i64, Fault> {
        let at = at.as_second();
        if at > self.change.now.at.0 {
            return refuse(422, "in_the_future", "This hasn't happened yet.");
        }
        Ok(at)
    }

    fn passed(&self, at: Option<Timestamp>) -> Result<Option<i64>, Fault> {
        at.map(|at| self.past(at)).transpose()
    }

    /// What was paid, and not taken back, is done: by the finish that has the ID of the points.
    fn settle_days(&self) -> Result<(), Fault> {
        self.change.run(
            "UPDATE occurrence SET state = 'done', finish = paid.id, reason = NULL FROM entry AS paid
             WHERE paid.source = occurrence.id AND paid.kind = 'award'
                AND NOT EXISTS (SELECT 1 FROM entry AS back WHERE back.undoes = paid.id AND back.kind = 'reversal')",
            json!({}),
        )
    }

    /// Every point is for something, every yes was paid, and every reward was paid for.
    fn nothing_is_loose(&self) -> Result<(), Fault> {
        const CHECKS: &[(&str, &str)] = &[
            (
                "Points are for something that isn't in it, or for another child's.",
                "SELECT 'true' AS json FROM entry
                 WHERE NOT EXISTS (SELECT 1 FROM occurrence WHERE occurrence.id = entry.source AND occurrence.child = entry.child)
                    AND NOT EXISTS (SELECT 1 FROM redemption WHERE redemption.id = entry.source AND redemption.child = entry.child)
                    AND NOT EXISTS (SELECT 1 FROM learning_award WHERE learning_award.id = entry.source
                        AND learning_award.child = entry.child)
                 LIMIT 1",
            ),
            (
                "A chore or routine was paid, but no parent's yes has the ID of the points.",
                "SELECT 'true' AS json FROM entry JOIN occurrence ON occurrence.id = entry.source
                 WHERE entry.kind = 'award' AND NOT EXISTS (SELECT 1 FROM finish WHERE finish.id = entry.id
                    AND finish.occurrence = entry.source AND finish.approved = 1 AND finish.points = entry.points)
                 LIMIT 1",
            ),
            (
                "A parent said yes to a chore or routine that wasn't paid.",
                "SELECT 'true' AS json FROM finish WHERE approved = 1
                    AND NOT EXISTS (SELECT 1 FROM entry WHERE entry.id = finish.id AND entry.kind = 'award')
                 LIMIT 1",
            ),
            (
                "Something done in a learning app wasn't paid, or not that much.",
                "SELECT 'true' AS json FROM learning_award WHERE NOT EXISTS (SELECT 1 FROM entry
                    WHERE entry.source = learning_award.id AND entry.kind = 'award' AND entry.points = learning_award.points)
                 LIMIT 1",
            ),
            (
                "A reward wasn't paid for.",
                "SELECT 'true' AS json FROM redemption WHERE NOT EXISTS (SELECT 1 FROM entry
                    WHERE entry.source = redemption.id AND entry.kind = 'spend' AND entry.points = -redemption.cost)
                 LIMIT 1",
            ),
        ];
        for (words, check) in CHECKS {
            if self.change.one::<bool>(check, json!({}))?.is_some() {
                return refuse(422, "loose_end", format!("{words} Nothing was kept."));
            }
        }
        Ok(())
    }

    fn compare(&self, totals: Vec<Total>) -> Result<(), Fault> {
        let here: Vec<Total> = self.change.rows(
            "SELECT json_object('child', id,
                'points', coalesce((SELECT points FROM balance WHERE balance.child = child.id), 0),
                'ipad', (SELECT coalesce(sum(seconds - used), 0) FROM credit
                    WHERE credit.child = child.id AND screen = 'ipad' AND closed = 0),
                'tv', (SELECT coalesce(sum(seconds - used), 0) FROM credit
                    WHERE credit.child = child.id AND screen = 'tv' AND closed = 0)) AS json
             FROM child",
            json!({}),
        )?;
        let named = totals.len();
        let mut there: HashMap<_, _> = totals.into_iter().map(|one| (one.child, one)).collect();
        let twice = named != there.len();
        let (mut unnamed, mut wrong) = (0, [0; 3]);
        for here in &here {
            let Some(there) = there.remove(&here.child) else {
                unnamed += 1;
                continue;
            };
            wrong[0] += u32::from(there.points != here.points);
            wrong[1] += u32::from(there.ipad != here.ipad);
            wrong[2] += u32::from(there.tv != here.tv);
            let Total {
                points, ipad, tv, ..
            } = *here;
            since_switch::remember(
                self.change,
                here.child,
                since_switch::Total { points, ipad, tv },
            )?;
        }
        if twice || !there.is_empty() || unnamed > 0 {
            let words = "no match: its totals aren't for exactly the household's children. Nothing was kept.";
            return refuse(422, "no_match", words);
        }
        let [points, ipad, tv] = wrong;
        if wrong != [0; 3] {
            let all = here.len();
            let words = format!(
                "no match, of {all} children: points of {points}, iPad time of {ipad}, TV time of {tv}. Nothing was kept."
            );
            return refuse(422, "no_match", words);
        }
        Ok(())
    }
}

/// Which line it was. What is in it stays out of the answer.
fn on_line(number: usize, fault: Fault) -> Fault {
    match fault {
        Fault::Refused(why) => refused(
            422,
            why.code,
            format!("Line {number}: {} Nothing was kept.", why.words),
        ),
        Fault::Broken => refused(
            422,
            "bad_line",
            format!("Line {number} doesn't fit. Nothing was kept."),
        ),
    }
}
