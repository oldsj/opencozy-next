//! Chores and routines: what a parent sets up. What happens with them each day is in `today.rs`.
use super::{
    credentials::Caller,
    live::Topic,
    people, today,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, created, nothing, ok},
    fault::{Fault, not_found, refuse, stale},
};
use api::{
    requests::{ChoresChange, ChoresRead},
    types::{Chore, DateState, Routine, RoutineStepsItem as Step},
};
use jiff::civil::Date;
use rules::{
    chores::{self as rule, State},
    day::{self, Days, Weekdays},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

pub const STEPS: &[&str] = &["
    CREATE TABLE task (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL CHECK (kind IN ('chore', 'routine')),
        child TEXT NOT NULL REFERENCES child (id),
        title TEXT NOT NULL,
        points INTEGER NOT NULL CHECK (points >= 0),
        days INTEGER NOT NULL CHECK (days BETWEEN 0 AND 127), -- `rules::day::Weekdays`
        date TEXT, -- the one day it is on, instead of days of the week
        since TEXT NOT NULL, -- the first day it was this child's
        steps TEXT NOT NULL, -- a routine's: a JSON list of {id, title}
        created INTEGER NOT NULL,
        archived INTEGER,
        version INTEGER NOT NULL DEFAULT 1,
        CHECK ((date IS NULL) = (days > 0))
    ) STRICT;

    -- A chore or routine on one day. Without a row nobody has touched it yet.
    CREATE TABLE occurrence (
        id TEXT PRIMARY KEY, -- `rules::day::occurrence_id`, and the source of its points
        task TEXT NOT NULL REFERENCES task (id),
        child TEXT NOT NULL REFERENCES child (id),
        day TEXT NOT NULL,
        points INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('open', 'waiting', 'done')),
        finish TEXT, -- the one that waits or was approved
        ticked TEXT NOT NULL, -- a JSON list of step IDs
        reason TEXT, -- why a parent sent it back
        UNIQUE (task, day),
        CHECK ((finish IS NULL) = (state = 'open'))
    ) STRICT;
    CREATE INDEX occurrence_day ON occurrence (day);

    -- Every time one was finished, and what a parent said to it. Those without an answer are in the inbox.
    CREATE TABLE finish (
        id TEXT PRIMARY KEY, -- also of the points it paid
        occurrence TEXT NOT NULL REFERENCES occurrence (id),
        child TEXT NOT NULL REFERENCES child (id),
        title TEXT NOT NULL,
        points INTEGER NOT NULL,
        at INTEGER NOT NULL,
        approved INTEGER,
        decided INTEGER,
        adult TEXT REFERENCES adult (id),
        CHECK ((approved IS NULL) = (decided IS NULL))
    ) STRICT;
    CREATE INDEX finish_waiting ON finish (at) WHERE decided IS NULL;
"];

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Chore,
    Routine,
}

/// How far ahead a chore's one date can be, in days.
const AHEAD: i64 = 366;
/// A chore with a date is off the lists this many days after a parent approved it. An open one, or one that
/// waits for a parent, never is.
const KEPT: i64 = 14;

/// One that isn't archived.
#[derive(Debug, Deserialize)]
pub struct Task {
    pub id: Uuid,
    pub kind: Kind,
    pub child: Uuid,
    pub title: String,
    pub points: i64,
    days: u8,
    date: Option<Date>,
    since: Date,
    /// When a chore with a date was approved for that date.
    pub approved: Option<i64>,
    pub steps: Vec<Step>,
    version: i64,
}

impl Task {
    /// The part that the rules know.
    pub fn rule(&self) -> rule::Task {
        rule::Task {
            id: self.id,
            child: self.child,
            points: self.points,
            days: match self.date {
                Some(date) => Days::Once(date),
                None => Days::Weekly(Weekdays(self.days)),
            },
            since: self.since,
            steps: self.steps.iter().map(|step| step.id).collect(),
        }
    }

    fn days(&self) -> Vec<i64> {
        (0..7).filter(|day| self.days & (1 << day) != 0).collect()
    }

    fn into_chore(self, look: &Look) -> Result<Chore, Fault> {
        let state = |date| -> Result<_, Fault> {
            Ok(match today::on(look, &self, date)?.state {
                State::Open if date < look.now.today() => DateState::Missed,
                State::Open => DateState::Open,
                State::Waiting(_) => DateState::Pending,
                State::Done(_) => DateState::Complete,
            })
        };
        Ok(Chore {
            date: self.date,
            date_state: self.date.map(state).transpose()?,
            days: self.days(),
            id: self.id,
            child_id: self.child,
            title: self.title,
            points: self.points,
            version: self.version,
        })
    }

    fn into_routine(self) -> Routine {
        Routine {
            days: self.days(),
            id: self.id,
            child_id: self.child,
            title: self.title,
            points: self.points,
            steps: self.steps,
            version: self.version,
        }
    }
}

/// One of them or all, oldest first.
pub fn tasks(look: &Look, only: Option<Uuid>) -> Result<Vec<Task>, Fault> {
    let oldest = day::add_days(look.now.today(), -KEPT);
    look.rows(
        // The parent's answer is thrown away after a while (`thin.rs`). By then the chore is long off the lists.
        "SELECT json_object('id', task.id, 'kind', task.kind, 'child', task.child, 'title', task.title,
            'points', task.points, 'days', task.days, 'date', task.date, 'since', task.since,
            'approved', finish.decided, 'steps', json(task.steps), 'version', task.version) AS json
         FROM task
            LEFT JOIN occurrence AS done ON done.task = task.id AND done.day = task.date AND done.state = 'done'
            LEFT JOIN finish ON finish.id = done.finish
         WHERE task.archived IS NULL AND task.id = coalesce(?1->>'only', task.id)
            AND (done.id IS NULL OR finish.decided >= ?1->>'oldest') ORDER BY task.created, task.rowid",
        json!({"only": only, "oldest": day::start_of(oldest, &look.now.zone).0}),
    )
}

pub fn task(look: &Look, kind: Kind, id: Uuid) -> Result<Task, Fault> {
    let task = tasks(look, Some(id))?.pop();
    task.filter(|task| task.kind == kind).ok_or_else(not_found)
}

pub fn read(look: &Look, caller: &Caller, wanted: ChoresRead) -> Result<Answer, Fault> {
    let kind = match wanted {
        ChoresRead::ListChores => Kind::Chore,
        ChoresRead::ListRoutines => Kind::Routine,
    };
    let mut all = tasks(look, None)?;
    all.retain(|task| task.kind == kind && caller.may_act_for(task.child));
    match kind {
        Kind::Chore => {
            let chores = all.into_iter().map(|task| task.into_chore(look));
            ok(&chores.collect::<Result<Vec<_>, _>>()?)
        }
        Kind::Routine => ok(&all.into_iter().map(Task::into_routine).collect::<Vec<_>>()),
    }
}

pub fn change(change: &Change, _: &Caller, wanted: ChoresChange) -> Result<Answer, Fault> {
    match wanted {
        ChoresChange::CreateChore { body } => {
            let new = Edit {
                child: body.child_id,
                title: &body.title,
                points: body.points,
                days: body.days.as_deref().unwrap_or_default(),
                date: body.date,
                steps: Vec::new(),
            };
            created(&new.create(change, Kind::Chore)?.into_chore(change)?)
        }
        ChoresChange::CreateRoutine { body } => {
            let new = Edit {
                child: body.child_id,
                title: &body.title,
                points: body.points,
                days: body.days.as_deref().unwrap_or_default(),
                date: None,
                steps: body.steps.iter().map(|title| (None, &**title)).collect(),
            };
            created(&new.create(change, Kind::Routine)?.into_routine())
        }
        ChoresChange::UpdateChore { chore_id, body } => {
            let edit = Edit {
                child: body.child_id,
                title: &body.title,
                points: body.points,
                days: &body.days,
                date: body.date,
                steps: Vec::new(),
            };
            let before = task(change, Kind::Chore, chore_id)?;
            ok(&edit
                .save(change, before, body.expected_version)?
                .into_chore(change)?)
        }
        ChoresChange::UpdateRoutine { routine_id, body } => {
            let steps = body.steps.iter();
            let edit = Edit {
                child: body.child_id,
                title: &body.title,
                points: body.points,
                days: &body.days,
                date: None,
                steps: steps.map(|step| (step.id, &*step.title)).collect(),
            };
            let before = task(change, Kind::Routine, routine_id)?;
            ok(&edit
                .save(change, before, body.expected_version)?
                .into_routine())
        }
        ChoresChange::ArchiveChore { chore_id } => archive(change, Kind::Chore, chore_id),
        ChoresChange::ArchiveRoutine { routine_id } => archive(change, Kind::Routine, routine_id),
    }
}

/// What a parent wrote in the form.
struct Edit<'a> {
    child: Uuid,
    title: &'a str,
    points: i64,
    days: &'a [i64],
    date: Option<Date>,
    /// A step of before keeps its ID, and with it today's tick.
    steps: Vec<(Option<Uuid>, &'a str)>,
}

impl Edit<'_> {
    fn create(self, change: &Change, kind: Kind) -> Result<Task, Fault> {
        people::live_child(change, self.child)?;
        let id = change.new_id()?;
        let steps = self.steps(change, &[])?;
        change.run(
            "INSERT INTO task (id, kind, child, title, points, days, date, since, steps, created)
             VALUES (?1->>'id', ?1->>'kind', ?1->>'child', ?1->>'title', ?1->>'points', ?1->>'days',
                ?1->>'date', ?1->>'since', ?1->>'steps', ?1->>'now')",
            json!({
                "id": id, "kind": kind, "child": self.child, "title": self.title.trim(), "points": self.points,
                "days": self.mask(change, None)?, "date": self.date, "since": change.now.today(), "steps": steps, "now": change.now.at.0,
            }),
        )?;
        change.tell(Topic::Today, Some(self.child));
        task(change, kind, id)
    }

    fn save(self, change: &Change, before: Task, expected: i64) -> Result<Task, Fault> {
        if before.version != expected {
            return Err(stale(match before.kind {
                Kind::Chore => "chore",
                Kind::Routine => "routine",
            }));
        }
        // An archived child keeps their chores, but gets no new ones.
        let moves = self.child != before.child;
        if moves && people::live_child(change, self.child).is_err() {
            let words = "That child isn’t in the household any more. Choose someone else.";
            return refuse(422, "no_such_child", words);
        }
        let since = if moves {
            change.now.today()
        } else {
            before.since
        };
        change.run(
            "UPDATE task SET child = ?1->>'child', title = ?1->>'title', points = ?1->>'points',
                days = ?1->>'days', date = ?1->>'date', since = ?1->>'since', steps = ?1->>'steps',
                version = version + 1
             WHERE id = ?1->>'id'",
            json!({
                "id": before.id, "child": self.child, "title": self.title.trim(), "points": self.points,
                "days": self.mask(change, before.date)?, "date": self.date, "since": since, "steps": self.steps(change, &before.steps)?,
            }),
        )?;
        change.tell(Topic::Today, Some(self.child));
        if moves {
            change.tell(Topic::Today, Some(before.child));
        }
        task(change, before.kind, before.id)
    }

    fn steps(&self, change: &Change, before: &[Step]) -> Result<Vec<Step>, Fault> {
        let mut steps: Vec<Step> = Vec::new();
        for (id, title) in &self.steps {
            let known = |id: &Uuid| {
                before.iter().any(|step| step.id == *id) && steps.iter().all(|step| step.id != *id)
            };
            let id = match id {
                Some(id) if known(id) => *id,
                Some(_) => {
                    let words = "A step was removed while you were editing. Check the routine and save again.";
                    return refuse(422, "no_such_step", words);
                }
                None => change.new_id()?,
            };
            steps.push(Step {
                id,
                title: title.trim().into(),
            });
        }
        Ok(steps)
    }

    /// The days of the week: all of them if none are named, and none if it has a date. The date it had
    /// before may stay, also when it is over.
    fn mask(&self, look: &Look, before: Option<Date>) -> Result<u8, Fault> {
        let days = self.days.iter().fold(0, |mask, day| mask | 1 << day);
        let Some(date) = self.date else {
            return Ok(if days == 0 { Weekdays::EVERY.0 } else { days });
        };
        if days != 0 {
            let words = "Choose days of the week or one date, not both.";
            return refuse(422, "days_and_date", words);
        }
        let today = look.now.today();
        let ahead = today..=day::add_days(today, AHEAD);
        if self.date != before && !ahead.contains(&date) {
            let words = "Choose a date from today on, at most a year ahead.";
            return refuse(422, "invalid_date", words);
        }
        Ok(0)
    }
}

/// It is on no list from now on. What waits for a parent still waits.
fn archive(change: &Change, kind: Kind, id: Uuid) -> Result<Answer, Fault> {
    let task = task(change, kind, id)?;
    change.run(
        "UPDATE task SET archived = ?1->>'now' WHERE id = ?1->>'id'",
        json!({"id": id, "now": change.now.at.0}),
    )?;
    change.tell(Topic::Today, Some(task.child));
    nothing()
}
