//! Calendar files from elsewhere: what is on, and that no file can keep us busy.

#![allow(clippy::unwrap_used)]

use jiff::tz::TimeZone;
use rules::day::zone;
use rules::ics::{Calendar, Event, Span, read};

fn new_york() -> TimeZone {
    zone("America/New_York").unwrap()
}

/// A file with these events, and `more` in front of them.
fn file(more: &str, events: &[impl AsRef<str>]) -> String {
    let event = |event: &_| format!("BEGIN:VEVENT\n{}\nEND:VEVENT\n", AsRef::as_ref(event));
    let events: Vec<String> = events.iter().map(event).collect();
    let events = events.concat();
    format!("BEGIN:VCALENDAR\nVERSION:2.0\n{more}{events}END:VCALENDAR\n").replace('\n', "\r\n")
}

fn calendar(from: &str, to: &str, file: &str) -> Option<Calendar> {
    read(
        file.as_bytes(),
        &new_york(),
        from.parse().unwrap(),
        to.parse().unwrap(),
    )
}

/// "start title" for each, in the order of the starts: a day, or a time in New York.
fn shown(events: Vec<Event>) -> Vec<String> {
    let show = |event: Event| {
        let start = match event.span {
            Span::Days(day, _) => day.to_string(),
            Span::Time(at, _) => {
                let at = jiff::Timestamp::from_second(at.0).unwrap();
                new_york().to_datetime(at).strftime("%F %H:%M").to_string()
            }
        };
        format!("{start} {}", event.title.unwrap_or_default())
            .trim()
            .to_owned()
    };
    let mut all: Vec<String> = events.into_iter().map(show).collect();
    all.sort();
    all
}

fn on(from: &str, to: &str, events: &[&str]) -> Vec<String> {
    let calendar = calendar(from, to, &file("", events)).unwrap();
    assert!(!calendar.too_much);
    shown(calendar.events)
}

/// The days of a rule for an event on whole days.
fn days(first: &str, rule: &str, from: &str, to: &str) -> Vec<String> {
    let event = format!("UID:a\nDTSTART;VALUE=DATE:{first}\nRRULE:{rule}");
    on(from, to, &[&event])
}

#[test]
fn a_lesson_stays_at_its_time_when_the_clocks_change() {
    // They go back in Berlin on October 25, and in New York on November 1.
    let lesson = "UID:a\nDTSTART;TZID=America/New_York:20261021T170000\nDTEND;TZID=America/New_York:20261021T180000\nRRULE:FREQ=WEEKLY\nSUMMARY:Practice";
    let expected = ["2026-10-28 17:00 Practice", "2026-11-04 17:00 Practice"];
    assert_eq!(on("2026-10-26", "2026-11-09", &[lesson]), expected);
    let call = "UID:b\nDTSTART;TZID=Europe/Berlin:20261020T180000\nRRULE:FREQ=WEEKLY";
    let expected = ["2026-10-20 12:00", "2026-10-27 13:00", "2026-11-03 12:00"];
    assert_eq!(on("2026-10-19", "2026-11-09", &[call]), expected);
    // 2:30 AM doesn't exist on March 14.
    let night = "UID:c\nDTSTART;TZID=America/New_York:20270313T023000\nRRULE:FREQ=DAILY;COUNT=3";
    let expected = ["2027-03-13 02:30", "2027-03-14 03:30", "2027-03-15 02:30"];
    assert_eq!(on("2027-03-01", "2027-04-01", &[night]), expected);
}

#[test]
fn a_time_is_where_the_file_says_or_not_at_all() {
    let weekly = |zone: &str| {
        format!("UID:{zone}\nDTSTART;TZID={zone}:20261020T180000\nRRULE:FREQ=WEEKLY;COUNT=3")
    };
    let berlin = ["2026-10-20 12:00", "2026-10-27 13:00", "2026-11-03 12:00"];
    let own = "BEGIN:VTIMEZONE
TZID:Our office
BEGIN:STANDARD
DTSTART:16010101T030000
TZOFFSETFROM:+0200
TZOFFSETTO:+0100
RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=10
END:STANDARD
BEGIN:DAYLIGHT
DTSTART:16010101T020000
TZOFFSETFROM:+0100
TZOFFSETTO:+0200
RRULE:FREQ=YEARLY;INTERVAL=1;BYDAY=-1SU;BYMONTH=3
END:DAYLIGHT
END:VTIMEZONE
BEGIN:VTIMEZONE
TZID:Fixed
BEGIN:STANDARD
DTSTART:16010101T000000
TZOFFSETFROM:+0530
TZOFFSETTO:+0530
END:STANDARD
END:VTIMEZONE
";
    // As everybody names it, as Outlook does, with a path in front, and as the file defines it.
    let path = "\"/example.org/2007:1/Europe/Berlin\"";
    for zone in [
        "Europe/Berlin",
        "W. Europe Standard Time",
        path,
        "Our office",
    ] {
        let file = file(own, &[weekly(zone)]);
        let events = calendar("2026-10-19", "2026-11-09", &file).unwrap().events;
        assert_eq!(shown(events), berlin, "{zone}");
    }
    let fixed = file(own, &[weekly("Fixed")]);
    let events = calendar("2026-10-27", "2026-10-28", &fixed).unwrap().events;
    assert_eq!(shown(events), ["2026-10-27 08:30"]);
    // Nobody knows where this is. The others still show, and a time without a zone is the family's.
    let family = "UID:b\nDTSTART:20261020T180000";
    assert_eq!(
        on("2026-10-19", "2026-11-09", &[&weekly("Nowhere"), family]),
        ["2026-10-20 18:00"]
    );
}

#[test]
fn a_private_event_has_no_title() {
    let titled = |class: &str| {
        let event = format!("UID:a\nDTSTART:20260907T210000Z\n{class}SUMMARY:Doctor");
        on("2026-09-07", "2026-09-08", &[&event]).concat()
    };
    for class in ["PRIVATE", "confidential", "X-FAMILY"] {
        assert_eq!(titled(&format!("CLASS:{class}\n")), "2026-09-07 17:00");
    }
    for class in ["", "CLASS:PUBLIC\n"] {
        assert_eq!(titled(class), "2026-09-07 17:00 Doctor");
    }
}

#[test]
fn a_time_can_be_left_out_moved_or_canceled() {
    let usual = "UID:a\nDTSTART;TZID=America/New_York:20260907T170000\nRRULE:FREQ=WEEKLY;COUNT=6\nEXDATE;TZID=America/New_York:20260914T170000,20260921T170000\nSUMMARY:Practice";
    let moved = "UID:a\nRECURRENCE-ID:20260928T210000Z\nDTSTART;TZID=America/New_York:20260930T183000\nSUMMARY:Practice (late)";
    let canceled = "UID:a\nRECURRENCE-ID;TZID=America/New_York:20261005T170000\nDTSTART;TZID=America/New_York:20261005T170000\nSTATUS:CANCELLED";
    let all = [usual, moved, canceled];
    let expected = [
        "2026-09-07 17:00 Practice",
        "2026-09-30 18:30 Practice (late)",
        "2026-10-12 17:00 Practice",
    ];
    assert_eq!(on("2026-09-01", "2026-12-01", &all), expected);
    // It is on the day it was moved to, and not on the one it was moved from.
    assert_eq!(on("2026-09-30", "2026-10-01", &all), [expected[1]]);
    assert_eq!(on("2026-09-28", "2026-09-29", &all), [""; 0]);
    // The moved one keeps its place in the series, and so who it is for.
    let time = |events: &[&str]| {
        let all = calendar("2026-09-28", "2026-10-01", &file("", events)).unwrap();
        all.events.first().unwrap().time
    };
    assert_eq!(time(&all), time(&[usual]));
}

#[test]
fn whole_days_and_what_goes_over_the_edge() {
    let camp = "UID:a\nDTSTART;VALUE=DATE:20260710\nDTEND;VALUE=DATE:20260713\nSUMMARY:Camp";
    assert_eq!(on("2026-07-12", "2026-07-13", &[camp]).len(), 1);
    assert_eq!(
        on("2026-07-13", "2026-07-14", &[camp]).len(),
        0,
        "the end isn't part of it"
    );
    let night = "UID:b\nDTSTART:20260711T020000Z\nDURATION:PT4H"; // 10 PM to 2 AM in New York
    assert_eq!(on("2026-07-10", "2026-07-11", &[night]).len(), 1);
    assert_eq!(on("2026-07-11", "2026-07-12", &[night]).len(), 1);
    assert_eq!(on("2026-07-12", "2026-07-13", &[night]).len(), 0);
    // The third day of a repeating one, which began before the days asked for.
    let trip = "UID:c\nDTSTART;VALUE=DATE:20260703\nDTEND;VALUE=DATE:20260706\nRRULE:FREQ=WEEKLY";
    assert_eq!(on("2026-07-12", "2026-07-13", &[trip]), ["2026-07-10"]);
}

#[test]
fn rules_mean_the_days_they_say() {
    let autumn = |first: &str, rule: &str| days(first, rule, "2026-09-01", "2026-12-01");
    // The second Tuesday, the last Friday, the last day, and the last working day.
    let expected = ["2026-09-08", "2026-10-13", "2026-11-10"];
    assert_eq!(autumn("20260908", "FREQ=MONTHLY;BYDAY=2TU"), expected);
    let expected = ["2026-09-25", "2026-10-30", "2026-11-27"];
    assert_eq!(autumn("20260925", "FREQ=MONTHLY;BYDAY=-1FR"), expected);
    let expected = ["2026-09-30", "2026-10-31", "2026-11-30"];
    assert_eq!(autumn("20260930", "FREQ=MONTHLY;BYMONTHDAY=-1"), expected);
    let expected = ["2026-09-30", "2026-10-30", "2026-11-30"];
    assert_eq!(
        autumn("20260930", "FREQ=MONTHLY;BYDAY=MO,TU,WE,TH,FR;BYSETPOS=-1"),
        expected
    );
    // Months without a 31st are left out, and years without a February 29.
    assert_eq!(autumn("20260831", "FREQ=MONTHLY"), ["2026-10-31"]);
    let leap = days("20240229", "FREQ=YEARLY", "2025-01-01", "2028-12-31");
    assert_eq!(leap, ["2028-02-29"]);
    // Thanksgiving, and every third week when nobody has looked for years.
    assert_eq!(
        autumn("20201126", "FREQ=YEARLY;BYMONTH=11;BYDAY=4TH"),
        ["2026-11-26"]
    );
    let expected = [
        "2026-09-07",
        "2026-09-28",
        "2026-10-19",
        "2026-11-09",
        "2026-11-30",
    ];
    assert_eq!(autumn("20200106", "FREQ=WEEKLY;INTERVAL=3"), expected);
    // Which day a week starts on matters: the example in RFC 5545.
    let rule = "FREQ=WEEKLY;INTERVAL=2;COUNT=4;BYDAY=TU,SU;WKST=";
    let weeks = |start: &str| {
        days(
            "19970805",
            &format!("{rule}{start}"),
            "1997-08-01",
            "1997-10-01",
        )
    };
    assert_eq!(
        weeks("MO"),
        ["1997-08-05", "1997-08-10", "1997-08-19", "1997-08-24"]
    );
    assert_eq!(
        weeks("SU"),
        ["1997-08-05", "1997-08-17", "1997-08-19", "1997-08-31"]
    );
}

#[test]
fn a_rule_ends_when_it_says() {
    let daily = |end: &str| {
        days(
            "20260910",
            &format!("FREQ=DAILY;{end}"),
            "2026-09-12",
            "2026-10-01",
        )
    };
    assert_eq!(
        daily("UNTIL=20260914"),
        ["2026-09-12", "2026-09-13", "2026-09-14"]
    );
    assert_eq!(daily("COUNT=4"), ["2026-09-12", "2026-09-13"]);
    // At 9 PM in New York it is the next day in UTC, which is how the end is written.
    let late = "UID:a\nDTSTART;TZID=America/New_York:20260910T210000\nRRULE:FREQ=DAILY;UNTIL=20260912T010000Z";
    assert_eq!(
        on("2026-09-01", "2026-10-01", &[late]),
        ["2026-09-10 21:00", "2026-09-11 21:00"]
    );
}

#[test]
fn a_rule_without_an_end_takes_no_time() {
    let autumn = |first: &str, rule: &str| days(first, rule, "2026-09-02", "2026-12-01").len();
    assert_eq!(autumn("19000101", "FREQ=DAILY"), 90);
    assert_eq!(autumn("20260201", "FREQ=YEARLY;BYMONTH=2;BYMONTHDAY=31"), 0);
    assert_eq!(
        autumn("20260901", "FREQ=DAILY;INTERVAL=9223372036854775807"),
        0
    );
    // What we can't follow is on once.
    let hourly = days("20260901", "FREQ=HOURLY", "2026-09-01", "2026-12-01");
    assert_eq!(hourly, ["2026-09-01"]);
}

#[test]
fn a_file_that_is_too_much_still_shows_the_rest() {
    let first = "UID:0\nDTSTART;VALUE=DATE:20260914\nSUMMARY:Picnic".to_owned();
    let autumn = |events: &[String]| {
        let started = std::time::Instant::now();
        let calendar = calendar("2026-09-01", "2026-12-01", &file("", events)).unwrap();
        assert!(
            started.elapsed().as_secs() < 20,
            "it took {:?}",
            started.elapsed()
        );
        assert!(calendar.too_much);
        let titles: Vec<_> = calendar
            .events
            .iter()
            .filter_map(|one| one.title.as_deref())
            .collect();
        assert!(titles.contains(&"Picnic"));
        calendar.events.len()
    };
    let with_first = |many: usize, event: &dyn Fn(usize) -> String| {
        let mut events = vec![first.clone()];
        events.extend((1..=many).map(event));
        autumn(&events)
    };
    // Rules that count from the year 1, too many events on these days, in all, and too many lines.
    let ancient =
        |n| format!("UID:{n}\nDTSTART;VALUE=DATE:00010101\nRRULE:FREQ=DAILY;COUNT=4000000000");
    assert_eq!(with_first(60, &ancient), 1);
    assert_eq!(
        with_first(30, &|n| format!(
            "UID:{n}\nDTSTART;VALUE=DATE:20260101\nRRULE:FREQ=DAILY"
        )),
        2_000
    );
    assert_eq!(
        with_first(30_000, &|n| format!("UID:{n}\nDTSTART:20200101T120000Z")),
        1
    );
    assert_eq!(with_first(1, &|_| "X:\n".repeat(300_000)), 1);
    // Exceptions beyond the limit don't count, and hold nobody up.
    let mut many =
        "UID:a\nDTSTART;VALUE=DATE:20260901\nRRULE:FREQ=DAILY;COUNT=5\nEXDATE:20260902".to_owned();
    many.push_str(&",20260903".repeat(500_000));
    assert_eq!(on("2026-09-01", "2026-12-01", &[&many]).len(), 3);
}

#[test]
fn a_broken_file_never_stops_us() {
    let from = "2026-09-01";
    let picnic = "UID:a\nDTSTART:20260914T120000Z\nDTEND:20260914T130000Z\nRRULE:FREQ=MONTHLY;BYDAY=2MO;UNTIL=20271231\nSUMMARY:Pic\n nic\\, with\\na cake \u{7}é\nLOCATION:The lake\nBEGIN:VALARM\nSUMMARY:Ring\nDURATION:PT5M\nEND:VALARM";
    let whole = file("", &[picnic]);
    let events = calendar(from, "2026-10-01", &whole).unwrap().events;
    assert_eq!(
        events.first().unwrap().title.as_deref(),
        Some("Picnic, with a cake é")
    );
    assert!(!format!("{events:?}").contains("lake"));
    // Something else, or only the beginning, which would look as if the rest was canceled.
    for text in [
        "",
        "BEGIN",
        "<html>BEGIN:VCALENDAR</html>",
        whole.get(..whole.len() - 9).unwrap(),
    ] {
        assert_eq!(calendar(from, "2026-10-01", text), None);
    }
    // Nothing without an ID or a time, and none of it stops the rest.
    let bad = [
        "DTSTART:20260914T120000Z",
        "UID:c\nDTSTART:soon",
        "UID:d\nDTSTART:20260914T120000Z\nDTEND:later",
    ];
    assert_eq!(
        on(from, "2026-10-01", &[&bad[..], &[picnic]].concat()).len(),
        1
    );
    // Whatever byte is wrong or missing, there is an answer.
    let bytes = whole.as_bytes();
    let (first, last) = (from.parse().unwrap(), "2026-12-01".parse().unwrap());
    for at in 0..bytes.len() {
        for wrong in [
            &b""[..],
            b"\xFF",
            b"\n",
            b":",
            b"-",
            b"9",
            b"999999999999999999999",
        ] {
            let (before, after) = bytes.split_at(at);
            let broken = [before, wrong, after.get(1..).unwrap()].concat();
            let _ = read(&broken, &new_york(), first, last);
        }
    }
}
