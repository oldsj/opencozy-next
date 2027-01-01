//! Chores and routines on a day: the list that every screen shows, ticks, and a parent's yes or no.
use super::{
    chores::{Kind, Task, task, tasks},
    credentials::Caller,
    inbox::{Decision, not_a_time_request},
    live::Topic,
    people,
    points::{self, Note},
    push::{self, What},
    work::{Change, Look},
};
use crate::{
    answer::{Answer, ok},
    fault::{Fault, must, not_found},
};
use api::{
    requests::{TodayChange, TodayRead},
    types::{self, DecisionState, InboxItem, TodayGroupKind, TodayItemState},
};
use jiff::civil::Date;
use rules::{
    chores::{Occurrence, State, Tick},
    day::{self, Days},
};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

pub fn read(look: &Look, caller: &Caller, wanted: TodayRead) -> Result<Answer, Fault> {
    let TodayRead::GetToday = wanted;
    let today = look.now.today();
    let since = day::start_of(today, &look.now.zone).0;
    let starts_on = (today < look.now.first_day).then_some(look.now.first_day);
    let list = list(look, today)?;
    let mut children = Vec::new();
    for child in people::children(look, None)? {
        if child.archived || !caller.may_act_for(child.id) {
            continue;
        }
        let of = |kind: Kind| {
            let own = move |(task, on_day): &&(Task, Occurrence)| {
                task.kind == kind && on_day.child == child.id
            };
            list.iter().filter(own)
        };
        let mut groups: Vec<_> = of(Kind::Routine)
            .map(|(task, on)| routine(task, on))
            .collect();
        let items: Vec<_> = of(Kind::Chore)
            .map(|(task, on)| item(task, on, today))
            .collect();
        if !items.is_empty() {
            groups.push(types::TodayGroup {
                id: child.id,
                kind: TodayGroupKind::Chores,
                title: "Chores".into(),
                status: None,
                done: items
                    .iter()
                    .all(|item| item.state == TodayItemState::Complete),
                pending: false,
                items,
            });
        }
        let items = || groups.iter().flat_map(|group| &group.items);
        let ticked = items().filter(|item| item.state != TodayItemState::Open);
        children.push(types::TodayChild {
            child: types::TodayChildChild {
                completed: count(ticked),
                total: count(items()),
                points: points::balance(look, child.id)?,
                earned_today: points::earned_since(look, child.id, since)?,
                id: child.id,
                name: child.name,
                color: child.color,
            },
            groups,
        });
    }
    ok(&types::Today {
        children,
        household_day: today,
        server_time: look.time()?,
        starts_on,
    })
}

/// The chores and routines on the list of a day. Every screen shows today's, and the AI service sees the same one
/// (`help_family.rs`).
pub fn list(look: &Look, date: Date) -> Result<Vec<(Task, Occurrence)>, Fault> {
    let today = look.now.today();
    let since = day::start_of(today, &look.now.zone).0;
    let mut list = Vec::new();
    for task in tasks(look, None)? {
        let rule = task.rule();
        // For today also the date of a chore that was missed.
        let day = match date == today {
            true => rule.days.day_for(today, today),
            false => date,
        };
        let on_day = on(look, &task, day)?;
        let shown = match on_day.state {
            // Nothing from before the first day can be ticked, so it isn't offered. Neither is a day from before
            // this child had it.
            State::Open => {
                let theirs = matches!(rule.days, Days::Once(_)) || day >= rule.since;
                theirs && day >= look.now.first_day && rule.days.has(day)
            }
            // A late one stays for the day on which a parent approved it.
            State::Done(_) if day < date => task.approved >= Some(since),
            // What was done on that day stays, also when its days were changed since.
            State::Waiting(_) | State::Done(_) => true,
        };
        if shown {
            list.push((task, on_day));
        }
    }
    // Missed ones first, the oldest at the top. The others keep their order.
    list.sort_by_key(|(_, on_day)| on_day.day);
    Ok(list)
}

fn count(items: impl Iterator) -> i64 {
    items.fold(0, |count, _| count + 1)
}

fn item(chore: &Task, on_day: &Occurrence, today: Date) -> types::TodayItem {
    types::TodayItem {
        date: (on_day.day < today).then_some(on_day.day),
        id: chore.id,
        title: chore.title.clone(),
        points: Some(on_day.points),
        state: state(on_day),
        rejected_reason: on_day.reason.clone(),
    }
}

fn routine(routine: &Task, on_day: &Occurrence) -> types::TodayGroup {
    let step = |step: &types::RoutineStepsItem| types::TodayItem {
        date: None,
        id: step.id,
        title: step.title.clone(),
        points: None,
        state: match state(on_day) {
            TodayItemState::Open if on_day.ticked.contains(&step.id) => TodayItemState::Complete,
            state => state,
        },
        rejected_reason: on_day.reason.clone(),
    };
    types::TodayGroup {
        id: routine.id,
        kind: TodayGroupKind::Routine,
        title: routine.title.clone(),
        status: match on_day.points {
            0 => None,
            1 => Some("1 point".into()),
            points => Some(format!("{points} points")),
        },
        done: matches!(on_day.state, State::Done(_)),
        pending: matches!(on_day.state, State::Waiting(_)),
        items: routine.steps.iter().map(step).collect(),
    }
}

const fn state(on_day: &Occurrence) -> TodayItemState {
    match on_day.state {
        State::Open => TodayItemState::Open,
        State::Waiting(_) => TodayItemState::Pending,
        State::Done(_) => TodayItemState::Complete,
    }
}

pub fn change(change: &Change, caller: &Caller, wanted: TodayChange) -> Result<Answer, Fault> {
    match wanted {
        TodayChange::CompleteChore { chore_id, body } => {
            let chore = task(change, Kind::Chore, chore_id)?;
            let (day, child) = body.map_or((None, None), |body| (body.day, body.child_id));
            ok(&item(
                &chore,
                &tick(change, caller, &chore, None, day, child)?,
                change.now.today(),
            ))
        }
        TodayChange::CheckRoutineStep {
            routine_id,
            step_id,
            body,
        } => {
            let whole = task(change, Kind::Routine, routine_id)?;
            let (day, child) = body.map_or((None, None), |body| (body.day, body.child_id));
            let on_day = tick(change, caller, &whole, Some(step_id), day, child)?;
            ok(&routine(&whole, &on_day))
        }
    }
}

fn tick(
    change: &Change,
    caller: &Caller,
    task: &Task,
    step: Option<Uuid>,
    day: Option<Date>,
    shown_for: Option<Uuid>,
) -> Result<Occurrence, Fault> {
    if !caller.may_act_for(task.child) {
        return Err(not_found());
    }
    people::live_child(change, task.child)?;
    let tick = Tick {
        id: change.new_id()?,
        step,
        by: caller.by(),
    };
    let today = change.now.today();
    let day = task.rule().days.day_for(day.unwrap_or(today), today);
    let mut on_day = on(change, task, day)?;
    if let Some(child) = shown_for {
        on_day.is_for(child)?;
    }
    let note = Note {
        title: &task.title,
        reason: None,
        by: caller.adult,
    };
    points::moved(change, task.child, on_day.id, note, |points| {
        Ok(on_day.tick(&task.rule(), tick, points, change.now)?)
    })?;
    save(change, &on_day)?;
    if on_day.state != State::Open {
        let approved = matches!(on_day.state, State::Done(_));
        change.run(
            "INSERT INTO finish (id, occurrence, child, title, points, at, approved, decided, adult)
             VALUES (?1->>'id', ?1->>'occurrence', ?1->>'child', ?1->>'title', ?1->>'points', ?1->>'now',
                iif(?1->>'approved', 1, NULL), iif(?1->>'approved', ?1->>'now', NULL), ?1->>'adult')",
            json!({
                "id": tick.id, "occurrence": on_day.id, "child": on_day.child, "title": task.title,
                "points": on_day.points, "now": change.now.at.0, "approved": approved, "adult": caller.adult,
            }),
        )?;
        if !approved {
            push::parents(change, What::Asked(tick.id))?;
        }
    }
    Ok(on_day)
}

/// This task on that day, as it is after the last edit.
pub fn on(look: &Look, task: &Task, day: Date) -> Result<Occurrence, Fault> {
    let task = task.rule();
    let stored = occurrence(look, day::occurrence_id(task.id, day))?;
    let mut on_day = stored.unwrap_or_else(|| Occurrence::new(&task, day));
    on_day.follow_edit(&task);
    Ok(on_day)
}

pub fn occurrence(look: &Look, id: Uuid) -> Result<Option<Occurrence>, Fault> {
    #[derive(Deserialize)]
    struct Row {
        task: Uuid,
        child: Uuid,
        day: Date,
        points: i64,
        state: String,
        finish: Option<Uuid>,
        ticked: Vec<Uuid>,
        reason: Option<String>,
    }
    let row: Option<Row> = look.one(
        "SELECT json_object('task', task, 'child', child, 'day', day, 'points', points, 'state', state,
            'finish', finish, 'ticked', json(ticked), 'reason', reason) AS json
         FROM occurrence WHERE id = ?1->>'id'",
        json!({"id": id}),
    )?;
    let Some(row) = row else {
        return Ok(None);
    };
    let state = match row.finish {
        None => State::Open,
        Some(finish) if row.state == "waiting" => State::Waiting(finish),
        Some(finish) => State::Done(finish),
    };
    Ok(Some(Occurrence {
        id,
        task: row.task,
        child: row.child,
        day: row.day,
        points: row.points,
        state,
        ticked: row.ticked,
        reason: row.reason,
    }))
}

pub fn save(change: &Change, on_day: &Occurrence) -> Result<(), Fault> {
    let (state, finish) = match on_day.state {
        State::Open => ("open", None),
        State::Waiting(finish) => ("waiting", Some(finish)),
        State::Done(finish) => ("done", Some(finish)),
    };
    change.run(
        "INSERT INTO occurrence (id, task, child, day, points, state, finish, ticked, reason)
         VALUES (?1->>'id', ?1->>'task', ?1->>'child', ?1->>'day', ?1->>'points', ?1->>'state',
            ?1->>'finish', ?1->>'ticked', ?1->>'reason')
         ON CONFLICT (id) DO UPDATE SET child = excluded.child, points = excluded.points,
            state = excluded.state, finish = excluded.finish, ticked = excluded.ticked, reason = excluded.reason",
        json!({
            "id": on_day.id, "task": on_day.task, "child": on_day.child, "day": on_day.day,
            "points": on_day.points, "state": state, "finish": finish, "ticked": on_day.ticked,
            "reason": on_day.reason,
        }),
    )?;
    change.tell(Topic::Today, Some(on_day.child));
    Ok(())
}

/// What a child finished and no parent has looked at.
pub fn waiting(look: &Look) -> Result<Vec<InboxItem>, Fault> {
    look.rows(
        // The patch leaves out what is null, as the contract does.
        "SELECT json_patch('{}', json_object('id', finish.id, 'title', finish.title,
            'kind', iif(task.kind = 'routine', 'routine', 'completion'),
            'points', nullif(finish.points, 0),
            'submittedAt', strftime('%FT%TZ', finish.at, 'unixepoch'),
            'child', json_object('id', child.id, 'name', child.name, 'color', child.color))) AS json
         FROM finish JOIN child ON child.id = finish.child
            JOIN occurrence ON occurrence.id = finish.occurrence JOIN task ON task.id = occurrence.task
         WHERE decided IS NULL AND child.archived IS NULL ORDER BY finish.at, finish.rowid",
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
    #[derive(Deserialize)]
    struct Finish {
        occurrence: Uuid,
        child: Uuid,
        title: String,
    }
    let finish: Option<Finish> = change.one(
        "SELECT json_object('occurrence', occurrence, 'child', child, 'title', title) AS json
         FROM finish WHERE id = ?1->>'id'",
        json!({"id": item}),
    )?;
    let Some(finish) = finish else {
        return Ok(None);
    };
    if !caller.may_act_for(finish.child) {
        return Err(not_found());
    }
    people::live_child(change, finish.child)?;
    let mut on_day = must(occurrence(change, finish.occurrence)?)?;
    let state = match decision {
        Decision::Yes => {
            let note = Note {
                title: &finish.title,
                reason: None,
                by: caller.adult,
            };
            points::moved(change, finish.child, on_day.id, note, |points| {
                Ok(on_day.approve(item, points, change.now)?)
            })?;
            DecisionState::Approved
        }
        Decision::No { reason } => {
            on_day.reject(item, reason.as_ref().map(|reason| reason.trim().into()))?;
            DecisionState::Rejected
        }
        Decision::Time(_) => return Err(not_a_time_request()),
    };
    save(change, &on_day)?;
    change.run(
        "UPDATE finish SET approved = ?1->>'approved', decided = ?1->>'now', adult = ?1->>'adult' WHERE id = ?1->>'id'",
        json!({
            "id": item, "approved": matches!(decision, Decision::Yes), "now": change.now.at.0,
            "adult": caller.adult,
        }),
    )?;
    ok(&types::Decision { id: item, state }).map(Some)
}
