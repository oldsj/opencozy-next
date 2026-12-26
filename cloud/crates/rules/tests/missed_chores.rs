//! A chore with a date that nobody did on it: it can be done on any later day, and pays once, for its date.

#![allow(clippy::unwrap_used)]

use jiff::civil::Date;
use rules::chores::{Occurrence, State, Task, Tick};
use rules::day::{Days, TimeOfDay, Weekdays, add_days, at, zone};
use rules::points::Points;
use rules::{By, Now, Refusal};
use uuid::Uuid;

const ROBIN: Uuid = Uuid::from_u128(1);
const WREN: Uuid = Uuid::from_u128(2);

fn date(text: &str) -> Date {
    text.parse().unwrap()
}

/// Noon on a day, in a family that is here since March 1.
fn noon(day: Date) -> Now {
    let zone = zone("America/New_York").unwrap();
    Now {
        at: at(day, TimeOfDay::parse("12:00").unwrap(), &zone),
        zone,
        first_day: date("2026-03-01"),
    }
}

fn chore(days: Days) -> Task {
    Task {
        id: Uuid::from_u128(3),
        child: ROBIN,
        points: 8,
        days,
        since: date("2026-03-01"),
        steps: Vec::new(),
    }
}

fn nothing(child: Uuid) -> Points {
    Points {
        child,
        balance: 0,
        entries: Vec::new(),
    }
}

/// A parent's tick that names a day, on the occurrence that this day means.
fn tick(task: &Task, named: Date, points: &mut Points, now: &Now) -> Result<Occurrence, Refusal> {
    let mut chore = Occurrence::new(task, task.days.day_for(named, now.today()));
    let tick = Tick {
        id: Uuid::from_u128(4),
        step: None,
        by: By::Parent,
    };
    chore.tick(task, tick, points, now)?;
    Ok(chore)
}

#[test]
fn a_missed_one_pays_once_for_its_own_date_however_late() {
    let saturday = date("2026-03-07");
    let task = chore(Days::Once(saturday));
    let own = Occurrence::new(&task, saturday).id;
    for late in [0, 1, 3, 400] {
        let now = noon(add_days(saturday, late));
        for named in [saturday, add_days(saturday, late / 2), now.today()] {
            let mut points = nothing(ROBIN);
            let mut done = tick(&task, named, &mut points, &now).unwrap();
            assert_eq!((done.id, done.day, points.balance), (own, saturday, 8));
            assert!(matches!(done.state, State::Done(_)));
            let again = Tick {
                id: Uuid::from_u128(5),
                step: None,
                by: By::Parent,
            };
            let refused = done.tick(&task, again, &mut points, &now);
            assert_eq!((refused, points.balance), (Err(Refusal::AlreadyDone), 8));
        }
    }
    // One on days of the week stays missed.
    let weekly = chore(Days::Weekly(Weekdays::EVERY));
    let refused = tick(
        &weekly,
        saturday,
        &mut nothing(ROBIN),
        &noon(add_days(saturday, 3)),
    );
    assert_eq!(refused.unwrap_err().code(), "too_late");
}

#[test]
fn nothing_from_before_the_first_day_pays() {
    let task = chore(Days::Once(date("2026-02-28")));
    let now = noon(date("2026-03-02"));
    for named in ["2026-02-28", "2026-03-01", "2026-03-02"] {
        let refused = tick(&task, date(named), &mut nothing(ROBIN), &now);
        assert_eq!(refused.unwrap_err().code(), "before_first_day");
    }
}

#[test]
fn a_tick_from_before_a_move_does_not_count_for_the_new_date() {
    let task = chore(Days::Once(date("2026-03-10")));
    for (today, named, code) in [
        ("2026-03-10", "2026-03-09", "not_on_list"),
        ("2026-03-12", "2026-03-09", "too_late"),
        ("2026-03-09", "2026-03-09", "not_on_list"),
        ("2026-03-09", "2026-03-10", "not_yet"),
        ("2026-03-11", "2026-03-12", "not_yet"),
    ] {
        let refused = tick(&task, date(named), &mut nothing(ROBIN), &noon(date(today)));
        assert_eq!(refused.unwrap_err().code(), code, "{named} on {today}");
    }
}

#[test]
fn a_missed_one_goes_to_another_child_and_the_first_ones_tick_does_not() {
    let saturday = date("2026-03-07");
    let now = noon(date("2026-03-11"));
    let mut task = chore(Days::Once(saturday));
    let mut chore = Occurrence::new(&task, saturday);
    (task.child, task.since) = (WREN, now.today());
    chore.follow_edit(&task);
    assert_eq!(chore.is_for(ROBIN).unwrap_err().code(), "not_on_list");
    assert_eq!(chore.is_for(WREN), Ok(()));
    let mut points = nothing(WREN);
    tick(&task, now.today(), &mut points, &now).unwrap();
    assert_eq!(points.balance, 8);
    assert!(tick(&task, saturday, &mut nothing(ROBIN), &now).is_err());
}
