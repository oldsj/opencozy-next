//! Chores and routines: tick, approve, reject and undo, and what they pay.
//!
//! A child's tick waits for a parent, and the points land when the parent approves. A parent's own
//! tick is approved at once.

use jiff::civil::Date;
use uuid::Uuid;

use crate::day::{Days, add_days, occurrence_id};
use crate::points::Points;
use crate::{By, Now, Refusal};

/// How many days back a tick still counts, for a wall screen that was offline. A chore with a date has no
/// such limit: it can be done until somebody does it.
pub const LATE_DAYS: i64 = 2;

/// A chore, or a routine with its steps.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Task {
    pub id: Uuid,
    pub child: Uuid,
    pub points: i64,
    pub days: Days,
    /// The first day it was this child's: when it was made, or given to them. Without it, a late tick
    /// by the child who had it before would pay the one who has it now. It says nothing about a chore with
    /// a date: whoever is given a missed one may do it.
    pub since: Date,
    /// A routine's steps. A chore has none.
    pub steps: Vec<Uuid>,
}

/// A chore or routine on one day.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Occurrence {
    /// Made from the task and the day (`day::occurrence_id`), and the source of its points.
    pub id: Uuid,
    pub task: Uuid,
    pub child: Uuid,
    pub day: Date,
    /// What it pays: the task's points when it was finished.
    pub points: i64,
    pub state: State,
    /// The steps ticked so far.
    pub ticked: Vec<Uuid>,
    /// Why a parent sent it back, until it is done again.
    pub reason: Option<String>,
}

/// Every finish has an ID, the one of the tick that made it. Approving, rejecting and undoing name
/// it, so a repeated or late answer never decides a newer finish.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum State {
    Open,
    /// Waiting for a parent: this is what the inbox shows.
    Waiting(Uuid),
    /// Approved. If it paid, its award has the same ID.
    Done(Uuid),
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Tick {
    pub id: Uuid,
    /// The step of a routine; none for a chore.
    pub step: Option<Uuid>,
    pub by: By,
}

impl Occurrence {
    /// A task on a day nobody has ticked it yet.
    pub fn new(task: &Task, day: Date) -> Self {
        Self {
            id: occurrence_id(task.id, day),
            task: task.id,
            child: task.child,
            day,
            points: task.points,
            state: State::Open,
            ticked: Vec::new(),
            reason: None,
        }
    }

    /// Ticks a chore, or one step of a routine. The day is the occurrence's: the day the tick names,
    /// not the day it arrives. `points` are those of the child who has the task now. Ticking a ticked
    /// step again changes nothing.
    pub fn tick(
        &mut self,
        task: &Task,
        tick: Tick,
        points: &mut Points,
        now: &Now,
    ) -> Result<(), Refusal> {
        let known = match tick.step {
            Some(step) => task.steps.contains(&step),
            None => task.steps.is_empty(),
        };
        if self.task != task.id || !known {
            return Err(Refusal::NotFound);
        }
        self.day_counts(task, now)?;
        if self.state != State::Open || points.has(tick.id) {
            return Err(Refusal::AlreadyDone);
        }
        // It may have been done when the task was edited, and undone since.
        self.follow_edit(task);
        self.ticked
            .extend(tick.step.filter(|step| !self.ticked.contains(step)));
        if !task.steps.iter().all(|step| self.ticked.contains(step)) {
            return Ok(());
        }
        self.reason = None;
        match tick.by {
            By::Child => self.state = State::Waiting(tick.id),
            By::Parent => self.pay(tick.id, points, now)?,
        }
        Ok(())
    }

    /// Refuses a tick that was made for another child: the task has moved to this one since.
    pub fn is_for(&self, child: Uuid) -> Result<(), Refusal> {
        if self.child == child {
            Ok(())
        } else {
            Err(Refusal::NotOnList {
                day: self.day_words(),
            })
        }
    }

    fn day_counts(&self, task: &Task, now: &Now) -> Result<(), Refusal> {
        self.not_before_first_day(now)?;
        let today = now.today();
        let day = self.day_words();
        if self.day > today {
            Err(Refusal::NotYet { day })
        } else if task.days == Days::Once(self.day) {
            Ok(())
        } else if self.day < add_days(today, -LATE_DAYS) {
            Err(Refusal::TooLate { day })
        } else if !task.days.has(self.day) || self.day < task.since {
            Err(Refusal::NotOnList { day })
        } else {
            Ok(())
        }
    }

    /// A parent says yes to a finish: its points land.
    pub fn approve(&mut self, finish: Uuid, points: &mut Points, now: &Now) -> Result<(), Refusal> {
        self.waits_for(finish)?;
        self.pay(finish, points, now)
    }

    /// A parent sends a finish back. It is open again, with every step unticked.
    pub fn reject(&mut self, finish: Uuid, reason: Option<String>) -> Result<(), Refusal> {
        self.waits_for(finish)?;
        self.reopen(reason);
        Ok(())
    }

    /// A parent takes back a finish that was approved, and its points. It is open again. Refused when
    /// the points are already spent.
    pub fn undo(
        &mut self,
        finish: Uuid,
        reversal: Uuid,
        points: &mut Points,
    ) -> Result<(), Refusal> {
        if self.state != State::Done(finish) {
            return Err(Refusal::AlreadyUndone);
        }
        if points.standing_award(self.id).is_some() {
            points.reverse(reversal, self.id)?;
        }
        self.reopen(None);
        Ok(())
    }

    /// Takes an occurrence along when its task is edited. If it is still open it gets the new points,
    /// keeps only ticks of steps that remain, and starts over for a new child. When every step that
    /// remains is ticked, the last tick goes too: only a tap finishes a routine. What is done or waiting
    /// stays as it is. A tick does this by itself. Use it for what the apps show until then.
    pub fn follow_edit(&mut self, task: &Task) {
        if self.state != State::Open {
            return;
        }
        self.points = task.points;
        self.ticked.retain(|step| task.steps.contains(step));
        if task.steps.iter().all(|step| self.ticked.contains(step)) {
            self.ticked.pop();
        }
        if self.child != task.child {
            self.child = task.child;
            self.reopen(None);
        }
    }

    fn waits_for(&self, finish: Uuid) -> Result<(), Refusal> {
        if self.state == State::Waiting(finish) {
            Ok(())
        } else {
            Err(Refusal::AlreadyDecided)
        }
    }

    fn pay(&mut self, finish: Uuid, points: &mut Points, now: &Now) -> Result<(), Refusal> {
        self.not_before_first_day(now)?;
        if points.child != self.child {
            return Err(Refusal::NotFound);
        }
        if self.points > 0 {
            points.award(finish, self.id, self.points)?;
        }
        self.state = State::Done(finish);
        Ok(())
    }

    fn reopen(&mut self, reason: Option<String>) {
        self.state = State::Open;
        self.ticked.clear();
        self.reason = reason;
    }

    fn not_before_first_day(&self, now: &Now) -> Result<(), Refusal> {
        if self.day < now.first_day {
            return Err(Refusal::BeforeFirstDay {
                day: self.day_words(),
            });
        }
        Ok(())
    }

    fn day_words(&self) -> String {
        self.day.strftime("%A, %B %-d").to_string()
    }
}
