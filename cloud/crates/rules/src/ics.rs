//! Reads a calendar file (iCalendar, RFC 5545) that somebody else made, and says what is on during the
//! days asked for.
//!
//! It takes the ID, the times and the title of each event, and leaves the rest unread: a place, a
//! description and guests never get any further. Neither does the title of an event that isn't public.
//!
//! The file is a stranger's. Everything in it has a limit, and what is over one is left out while the rest
//! still shows. An event whose time isn't sure is left out too: an hour off is worse than missing.
//!
//! When repeating events happen is in `repeats.rs`, and where a time is meant in `ics_zones.rs`.

use std::collections::{BTreeMap, BTreeSet};

use jiff::civil::{Date, DateTime, Time};
use jiff::tz::TimeZone;

use crate::Moment;
use crate::day::{add_days, date_of, start_of};
use crate::ics_zones::Zones;
use crate::repeats::{Rule, starts};

/// The most events on the days asked for. A family's calendar has a few hundred.
const MOST_EVENTS: usize = 2_000;
/// The most lines, and the most events in all, also those of other years.
const MOST_LINES: usize = 200_000;
const MOST_ENTRIES: usize = 20_000;
/// The most times that one event adds, and the most it leaves out.
const MOST_TIMES: usize = 1_000;
/// The most days that all repeating events of a file may look at. Each has a limit of its own too.
const WORK: u32 = 5_000_000;
/// The longest event.
const LONGEST_DAYS: i64 = 366;
const LONGEST_TITLE: usize = 200;
const DAY_S: i64 = 24 * 60 * 60;

/// When something starts: on a day of its own, or at a moment.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub enum When {
    Day(Date),
    At(Moment),
}

/// From when to when. The end isn't part of it, as with every day and time here.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Span {
    Days(Date, Date),
    Time(Moment, Moment),
}

impl Span {
    /// Whether any of it is on the days from `from` to before `to`. Something without a length counts where
    /// it is.
    pub fn touches(self, from: Date, to: Date, zone: &TimeZone) -> bool {
        match self {
            Self::Days(start, end) => start < to && end > from,
            Self::Time(start, end) => {
                let from = start_of(from, zone);
                start < start_of(to, zone) && (end > from || start >= from)
            }
        }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Event {
    /// The file's own ID for it, the same for each time it repeats.
    pub uid: String,
    /// Which time it is, if it repeats: when it was first meant to start. It stays when that one is moved.
    pub time: Option<When>,
    pub span: Span,
    /// Without one somebody is just busy.
    pub title: Option<String>,
    pub tentative: bool,
}

#[derive(Debug, Default, PartialEq, Eq)]
pub struct Calendar {
    pub events: Vec<Event>,
    /// Something was over a limit and isn't in here.
    pub too_much: bool,
}

/// What is on from `from` to before `to`. `family` is where the family is, for times that don't say where.
/// `None` if this isn't a calendar, or only the beginning of one: what is missing would look canceled.
pub fn read(file: &[u8], family: &TimeZone, from: Date, to: Date) -> Option<Calendar> {
    let file = file.trim_ascii();
    let file = file.strip_prefix(b"\xEF\xBB\xBF").unwrap_or(file);
    let begins = file.get(..15)?.eq_ignore_ascii_case(b"BEGIN:VCALENDAR");
    let ends = file
        .get(file.len() - 13..)?
        .eq_ignore_ascii_case(b"END:VCALENDAR");
    if !begins || !ends {
        return None;
    }
    let mut calendar = Calendar::default();
    let (lines, all_lines) = lines(file);
    let defined = components(&lines, "VTIMEZONE");
    let zones = Zones::new(family, &defined);
    let entries = components(&lines, "VEVENT");
    calendar.too_much = !all_lines || entries.len() > MOST_ENTRIES;

    let mut all: BTreeMap<String, Series> = BTreeMap::new();
    for component in entries.iter().take(MOST_ENTRIES) {
        let Some((uid, time, entry)) = entry(&component.own, &zones) else {
            continue;
        };
        let series = all.entry(uid).or_default();
        match time {
            Some(time) => drop(series.changed.insert(time, entry)),
            None => drop(series.usual.get_or_insert(entry)),
        }
    }

    let mut work = WORK;
    for (uid, Series { usual, changed }) in all {
        let mut add = |one: &Entry, time: Option<When>, start: When| {
            let span = one.span(start);
            if one.canceled || !span.touches(from, to, family) {
                return;
            }
            if calendar.events.len() >= MOST_EVENTS {
                calendar.too_much = true;
                return;
            }
            calendar.events.push(Event {
                uid: uid.clone(),
                time,
                span,
                title: one.title.clone(),
                tentative: one.tentative,
            });
        };
        let mut stopped = false;
        if let Some(usual) = &usual {
            if usual.canceled {
                continue; // all of it
            }
            if usual.repeats() {
                let early = add_days(from, -usual.length.div_euclid(DAY_S) - 2);
                let (all, whole) = starts(usual, early, add_days(to, 1), &mut work);
                stopped = !whole;
                for start in all.into_iter().filter(|one| !changed.contains_key(one)) {
                    add(usual, Some(start), start);
                }
            } else {
                add(usual, None, usual.start);
            }
        }
        for (time, one) in &changed {
            add(one, Some(*time), one.start);
        }
        calendar.too_much |= stopped;
    }
    Some(calendar)
}

/// Everything with the same ID: what is usual, and the times that were changed on their own.
#[derive(Default)]
struct Series {
    usual: Option<Entry>,
    changed: BTreeMap<When, Entry>,
}

/// One VEVENT.
pub(crate) struct Entry {
    pub start: When,
    /// The same on a clock, where it takes place.
    pub local: DateTime,
    pub zone: TimeZone,
    /// In seconds, whole days for `When::Day`.
    length: i64,
    pub rule: Option<Rule>,
    /// Also at these times, and not at those.
    pub also: BTreeSet<When>,
    pub except: BTreeSet<When>,
    title: Option<String>,
    tentative: bool,
    canceled: bool,
}

impl Entry {
    fn repeats(&self) -> bool {
        self.rule.is_some() || !self.also.is_empty()
    }

    fn span(&self, start: When) -> Span {
        match start {
            When::Day(day) => Span::Days(day, add_days(day, self.length / DAY_S)),
            When::At(at) => Span::Time(at, at + self.length),
        }
    }
}

/// A long line goes on in the next one, behind a space, even in the middle of a letter. Says too whether
/// these are all.
fn lines(file: &[u8]) -> (Vec<String>, bool) {
    let mut lines: Vec<Vec<u8>> = Vec::new();
    let mut rest = file.split(|byte| *byte == b'\n');
    for line in rest.by_ref() {
        let line = line.strip_suffix(b"\r").unwrap_or(line);
        let full = lines.len() >= MOST_LINES;
        match (line, lines.last_mut()) {
            ([b' ' | b'\t', more @ ..], Some(last)) => last.extend(more),
            ([], _) => {}
            _ if full => break,
            _ => lines.push(line.to_vec()),
        }
    }
    let whole = rest.next().is_none();
    let text = |line: Vec<u8>| String::from_utf8_lossy(&line).into_owned();
    (lines.into_iter().map(text).collect(), whole)
}

/// What stands between a BEGIN and its END.
#[derive(Default)]
pub(crate) struct Component {
    pub own: Vec<Property>,
    /// The parts inside it, such as an alarm, each with its name.
    pub parts: Vec<(String, Vec<Property>)>,
}

fn components(lines: &[String], name: &str) -> Vec<Component> {
    let mut all = Vec::new();
    let mut open: Option<Component> = None;
    let mut depth = 0_u32; // of the parts inside it
    for property in lines.iter().filter_map(|line| Property::read(line)) {
        let Some(component) = &mut open else {
            let begins = property.name == "BEGIN" && property.value.trim() == name;
            open = begins.then(Component::default);
            continue;
        };
        match property.name.as_str() {
            "BEGIN" => {
                depth += 1;
                component
                    .parts
                    .push((property.value.trim().to_owned(), Vec::new()));
            }
            "END" if depth > 0 => depth -= 1,
            "END" => all.extend(open.take()),
            _ if depth == 0 => component.own.push(property),
            _ => {
                if let Some((_, part)) = component.parts.last_mut() {
                    part.push(property);
                }
            }
        }
    }
    all
}

/// `NAME;PARAMETER=VALUE:VALUE`
pub(crate) struct Property {
    name: String,
    /// `TZID`: where a time is meant.
    zone: Option<String>,
    pub value: String,
}

impl Property {
    fn read(line: &str) -> Option<Self> {
        let mut quoted = false;
        let colon = line.find(|c| {
            quoted ^= c == '"';
            c == ':' && !quoted
        })?;
        let (head, value) = line.split_at(colon);
        let mut parts = head.split(';');
        let name = parts.next()?.trim().to_ascii_uppercase();
        let zone = parts
            .filter_map(|part| part.split_once('='))
            .find(|(name, _)| name.trim().eq_ignore_ascii_case("TZID"))
            .map(|(_, zone)| zone.trim().trim_matches('"').to_owned());
        Some(Self {
            name,
            zone,
            value: value.get(1..)?.to_owned(),
        })
    }

    /// The times in it, separated by commas. One that isn't sure is left out.
    fn times(&self, zones: &Zones) -> impl Iterator<Item = (When, DateTime, TimeZone)> {
        let texts = self.value.split(',').take(MOST_TIMES);
        texts.filter_map(|text| time(text.trim(), self.zone.as_deref(), zones))
    }
}

pub(crate) fn find<'a>(properties: &'a [Property], name: &str) -> Option<&'a Property> {
    properties.iter().find(|property| property.name == name)
}

/// A `DATE`, or a `DATE-TIME` in UTC, in a zone, or wherever the family is.
fn time(text: &str, zone: Option<&str>, zones: &Zones) -> Option<(When, DateTime, TimeZone)> {
    if text.len() == 8 {
        let day: Date = text.parse().ok()?;
        return Some((When::Day(day), day.to_datetime(Time::MIN), TimeZone::UTC));
    }
    let (text, zone) = match text.strip_suffix('Z') {
        Some(text) => (text, TimeZone::UTC),
        None => (text, zones.find(zone)?),
    };
    let local: DateTime = text.parse().ok()?;
    Some((When::At(moment(local, &zone)?), local, zone))
}

/// A time that the clocks skip or have twice is handled as in `day.rs`.
pub(crate) fn moment(local: DateTime, zone: &TimeZone) -> Option<Moment> {
    let at = zone.to_ambiguous_timestamp(local).compatible().ok()?;
    Some(Moment(at.as_second()))
}

/// An event with its ID and, for a time that was changed, which one that is. `None` if that isn't sure.
fn entry(properties: &[Property], zones: &Zones) -> Option<(String, Option<When>, Entry)> {
    let time = |name: &str| match find(properties, name) {
        Some(property) => property.times(zones).next().map(Some),
        None => Some(None),
    };
    let uid = find(properties, "UID")?.value.trim().to_owned();
    if uid.is_empty() {
        return None;
    }
    let (start, local, zone) = time("DTSTART")??;
    let length = match (start, time("DTEND")?.map(|(end, ..)| end)) {
        (When::Day(start), Some(When::Day(end))) => start.duration_until(end).as_secs(),
        (When::At(start), Some(When::At(end))) => end - start,
        (_, Some(_)) => return None,
        (_, None) => match find(properties, "DURATION") {
            Some(length) => duration(&length.value)?,
            None => 0,
        },
    };
    let length = match start {
        When::Day(_) => length.div_euclid(DAY_S).max(1) * DAY_S,
        When::At(_) => length.max(0),
    };
    if length > LONGEST_DAYS * DAY_S {
        return None;
    }
    let several = |name: &str| -> BTreeSet<When> {
        let named = properties.iter().filter(|property| property.name == name);
        let times = named.flat_map(|property| property.times(zones));
        let alike = |(when, there, _): (When, DateTime, TimeZone)| match (start, when) {
            // Some programs write a time for an event that has only days.
            (When::Day(_), When::At(_)) => Some(When::Day(there.date())),
            // And some write a day for one that has a time: the one on that day.
            (When::At(_), When::Day(day)) => {
                moment(day.to_datetime(local.time()), &zone).map(When::At)
            }
            _ => Some(when),
        };
        times.take(MOST_TIMES).filter_map(alike).collect()
    };
    let changed = time("RECURRENCE-ID")?.map(|(when, ..)| when);
    let word = |name: &str| Some(find(properties, name)?.value.trim().to_ascii_uppercase());
    let status = word("STATUS");
    // PRIVATE, CONFIDENTIAL, or a word that only their program knows: then it's private too, says the RFC.
    let private = word("CLASS").is_some_and(|class| class != "PUBLIC");
    let entry = Entry {
        start,
        local,
        length,
        // One that we can't follow is as if there was none: the first time is sure.
        rule: find(properties, "RRULE").and_then(|rule| Rule::read(&rule.value, local, &zone)),
        also: several("RDATE"),
        except: several("EXDATE"),
        title: find(properties, "SUMMARY")
            .filter(|_| !private)
            .and_then(|title| title_of(&title.value)),
        tentative: status.as_deref() == Some("TENTATIVE"),
        canceled: status.as_deref() == Some("CANCELLED"),
        zone,
    };
    Some((uid, changed, entry))
}

/// `P1DT2H30M` or `P2W`, in seconds.
fn duration(text: &str) -> Option<i64> {
    let text = text.trim();
    let text = text.strip_prefix('+').unwrap_or(text).strip_prefix('P')?;
    let (mut all, mut number) = (0_i64, None);
    for c in text.chars() {
        let unit = match c {
            'T' => continue,
            'W' => 7 * DAY_S,
            'D' => DAY_S,
            'H' => 60 * 60,
            'M' => 60,
            'S' => 1,
            _ => {
                let digit = i64::from(c.to_digit(10)?);
                number = Some(
                    number
                        .unwrap_or(0_i64)
                        .checked_mul(10)?
                        .checked_add(digit)?,
                );
                continue;
            }
        };
        all = all.checked_add(number.take()?.checked_mul(unit)?)?;
    }
    Some(all)
}

fn title_of(text: &str) -> Option<String> {
    let mut plain = String::new();
    let mut letters = text.chars();
    while let Some(c) = letters.next() {
        let c = match c {
            '\\' => match letters.next() {
                Some('n' | 'N') | None => ' ',
                Some(c) => c,
            },
            c => c,
        };
        if !c.is_control() {
            plain.push(c);
        }
    }
    let short: String = plain.trim().chars().take(LONGEST_TITLE).collect();
    let short = short.trim_end();
    (!short.is_empty()).then(|| short.to_owned())
}

/// The day of a start, where it takes place.
pub(crate) fn day_of(when: When, zone: &TimeZone) -> Date {
    match when {
        When::Day(day) => day,
        When::At(at) => date_of(at, zone),
    }
}
