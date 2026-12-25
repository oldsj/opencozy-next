//! The days the clocks change, and the IDs that must match the ones the Go server made.

#![allow(clippy::unwrap_used)]

use jiff::Timestamp;
use jiff::civil::Date;
use rules::day::{
    AllowedHours, HoursNow, OpenHours, TimeOfDay, Weekdays, Window, at, by_day, date_of,
    occurrence_id, start_of, zone,
};
use rules::{Moment, Now};
use uuid::Uuid;

const NEW_YORK: &str = "America/New_York";
const BERLIN: &str = "Europe/Berlin";
const LONDON: &str = "Europe/London";
const SANTIAGO: &str = "America/Santiago";
const TOKYO: &str = "Asia/Tokyo";

fn date(text: &str) -> Date {
    text.parse().unwrap()
}

fn time(text: &str) -> TimeOfDay {
    TimeOfDay::parse(text).unwrap()
}

fn moment(text: &str) -> Moment {
    Moment(text.parse::<Timestamp>().unwrap().as_second())
}

fn window(from: &str, to: &str) -> Window {
    Window {
        from: time(from),
        to: time(to),
    }
}

#[test]
fn a_time_of_day_on_a_clock_change_day() {
    for (name, day, clock, expected) in [
        // Skipped: the offset from before the gap, so an hour later.
        (NEW_YORK, "2026-03-08", "01:59", "2026-03-08T01:59:00-05:00"),
        (NEW_YORK, "2026-03-08", "02:00", "2026-03-08T03:00:00-04:00"),
        (NEW_YORK, "2026-03-08", "02:30", "2026-03-08T03:30:00-04:00"),
        (BERLIN, "2026-03-29", "02:30", "2026-03-29T03:30:00+02:00"),
        (LONDON, "2026-03-29", "01:30", "2026-03-29T02:30:00+01:00"),
        // Twice: the first one.
        (NEW_YORK, "2026-11-01", "01:30", "2026-11-01T01:30:00-04:00"),
        (NEW_YORK, "2026-11-01", "02:00", "2026-11-01T02:00:00-05:00"),
        (BERLIN, "2026-10-25", "02:30", "2026-10-25T02:30:00+02:00"),
        (LONDON, "2026-10-25", "01:30", "2026-10-25T01:30:00+01:00"),
        // Clocks that change at midnight: that day starts at 01:00.
        (SANTIAGO, "2026-09-06", "00:00", "2026-09-06T01:00:00-03:00"),
        (SANTIAGO, "2026-09-05", "24:00", "2026-09-06T01:00:00-03:00"),
        (TOKYO, "2026-03-08", "02:30", "2026-03-08T02:30:00+09:00"),
    ] {
        let found = at(date(day), time(clock), &zone(name).unwrap());
        assert_eq!(found, moment(expected), "{name} {day} {clock}");
    }
}

#[test]
fn the_length_of_a_day_and_of_a_night() {
    for (name, day, day_hours, night_hours) in [
        (NEW_YORK, "2026-03-07", 24, 7),
        (NEW_YORK, "2026-03-08", 23, 8),
        (NEW_YORK, "2026-10-31", 24, 9),
        (NEW_YORK, "2026-11-01", 25, 8),
        (BERLIN, "2026-03-29", 23, 8),
        (BERLIN, "2026-10-25", 25, 8),
        (SANTIAGO, "2026-09-06", 23, 8),
        (TOKYO, "2026-03-08", 24, 8),
    ] {
        let zone = zone(name).unwrap();
        let start = start_of(date(day), &zone);
        let end = start_of(date(day).tomorrow().unwrap(), &zone);
        assert_eq!(end - start, day_hours * 3600, "{name} {day}");
        assert_eq!(date_of(start, &zone), date(day));
        assert_eq!(date_of(end + -1, &zone), date(day));

        let (from, to) = window("22:00", "06:00").on(date(day), &zone);
        assert_eq!(
            to - from,
            night_hours * 3600,
            "the night after {name} {day}"
        );
    }
}

#[test]
fn hours_on_a_clock_change_day() {
    let now = |at| Now {
        at: moment(at),
        zone: zone(NEW_YORK).unwrap(),
        first_day: date("2026-01-01"),
    };
    // Sunday 02:30 doesn't exist on March 8.
    let hours = AllowedHours::new(window("02:30", "20:00"), window("08:00", "21:00")).unwrap();
    let opens = moment("2026-03-08T03:30:00-04:00");
    let closes = moment("2026-03-08T20:00:00-04:00");
    let early = now("2026-03-08T01:59:59-05:00");
    assert_eq!(hours.status(&early), HoursNow::Closed { opens });
    let open = now("2026-03-08T03:30:00-04:00");
    assert_eq!(hours.status(&open), HoursNow::Open { closes });

    // Open overnight, across both changes.
    let hours = OpenHours::new(time("21:00"), time("07:00"), Weekdays::EVERY).unwrap();
    for (opens, closes, length) in [
        ("2026-03-07T21:00:00-05:00", "2026-03-08T07:00:00-04:00", 9),
        ("2026-10-31T21:00:00-04:00", "2026-11-01T07:00:00-05:00", 11),
    ] {
        let zone = zone(NEW_YORK).unwrap();
        let (opens, closes) = (moment(opens), moment(closes));
        assert_eq!(closes - opens, length * 3600);
        assert_eq!(hours.closes(opens + -1, &zone), None);
        assert_eq!(hours.closes(opens, &zone), Some(closes));
        assert_eq!(hours.closes(closes + -1, &zone), Some(closes));
        assert_eq!(hours.closes(closes, &zone), None);
    }
}

#[test]
fn a_span_over_days_that_start_or_end_with_a_clock_change() {
    // In Santiago September 6 starts at 01:00, and April 4 has its last hour twice.
    for (from, to, days) in [
        (
            "2026-09-05T12:00:00-04:00",
            "2026-09-07T12:00:00-03:00",
            [("2026-09-05", 12), ("2026-09-06", 23), ("2026-09-07", 12)],
        ),
        (
            "2026-04-04T12:00:00-03:00",
            "2026-04-06T12:00:00-04:00",
            [("2026-04-04", 13), ("2026-04-05", 24), ("2026-04-06", 12)],
        ),
    ] {
        let days = days.map(|(day, hours)| (date(day), hours * 3600));
        let found = by_day(moment(from), moment(to), &zone(SANTIAGO).unwrap());
        assert_eq!(found, days);
    }
}

#[test]
fn only_real_zones() {
    for name in ["", "Local", "EST", "Nowhere/Nothing", "Etc/Unknown"] {
        assert!(zone(name).is_none(), "{name}");
    }
    assert!(zone("UTC").is_some());
}

#[test]
fn the_same_occurrence_ids_as_the_go_server() {
    let task: Uuid = "0190a000-0000-7000-8000-000000000101".parse().unwrap();
    let expected: Uuid = "311d9827-29f9-5f42-92eb-07e95548a6f9".parse().unwrap();
    assert_eq!(occurrence_id(task, date("2026-03-09")), expected);
}
