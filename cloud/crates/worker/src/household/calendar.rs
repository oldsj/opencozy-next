//! Calendars from elsewhere: links that a parent added, which a job fetches again and again, and those that
//! something in the house sends. Only the title and the times of the coming weeks are kept, and which
//! children a parent said an event is for.
use super::{
    Household,
    credentials::Caller,
    google::{self, Followed},
    jobs,
    live::Topic,
    people,
    work::{Change, Look},
};
use crate::{
    APP_NAME,
    answer::{Answer, created, nothing, ok},
    fault::{Fault, must, not_found, refuse, stale},
    feed,
};
use api::{
    requests::{CalendarChange, CalendarRead},
    types::{
        AssignChildrenScope, CalendarErrorCode, CalendarEvent, CalendarEventDetail,
        CalendarEventDetailStatus, CalendarEventStatus, CalendarList, CalendarResponse,
        CalendarSource, CalendarSourceProvider, HouseEvents, Maker, NewCalendarLink,
        NewHouseCalendar, OutdatedCalendar, ProfileColor,
    },
};
use jiff::{Timestamp, civil::Date, tz::TimeZone};
use rules::{
    Moment, Now,
    day::add_days,
    ics::{self, Span, When},
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{BTreeMap, BTreeSet};
use uuid::Uuid;

const MOST_CALENDARS: usize = 50;
/// The most days that anybody can see or send at once.
const MOST_DAYS: i64 = 42;
/// Kept from yesterday until this many days after today.
const AHEAD_DAYS: i64 = 92;
/// Without news for this long, the events of a calendar may be old.
const OLD_S: i64 = 3 * 60 * 60;
/// How often a link is fetched, and how long after the first time it didn't work. That doubles each time.
const EVERY_S: i64 = 30 * 60;
const AGAIN_S: i64 = 5 * 60;
const AGAIN_AT_MOST_S: i64 = 6 * 60 * 60;
/// A new link is fetched at once, so there is a limit on how many a family can add within an hour.
const LINKS_AN_HOUR: usize = 20;
/// Who an event is for is kept this long after the last time we saw it: a birthday comes back.
const KEEP_CHOICE_S: i64 = 400 * 24 * 60 * 60;

pub const STEPS: &[&str] = &["
    CREATE TABLE calendar (
        id TEXT PRIMARY KEY,
        provider TEXT NOT NULL,
        link TEXT, -- sealed: whoever knows it can read the calendar
        house_key TEXT UNIQUE, -- what the house calls it
        name TEXT NOT NULL,
        color TEXT NOT NULL,
        shown INTEGER NOT NULL CHECK (shown IN (0, 1)), -- on the wall
        version INTEGER NOT NULL DEFAULT 1,
        created INTEGER NOT NULL,
        synced INTEGER, -- when its events last came
        error TEXT, -- why they didn't come the last time, or not all of them
        fails INTEGER NOT NULL DEFAULT 0, -- since then
        CHECK ((link IS NOT NULL) = (provider = 'ics')),
        CHECK ((house_key IS NOT NULL) = (provider = 'house'))
    ) STRICT;

    CREATE TABLE calendar_event (
        id TEXT PRIMARY KEY, -- made from the calendar, its own ID for the event and which time it is
        calendar TEXT NOT NULL REFERENCES calendar (id) ON DELETE CASCADE,
        series TEXT NOT NULL,
        repeats INTEGER NOT NULL CHECK (repeats IN (0, 1)),
        title TEXT,
        tentative INTEGER NOT NULL CHECK (tentative IN (0, 1)),
        starts INTEGER, -- with a time
        ends INTEGER,
        first_day TEXT, -- or on whole days
        end_day TEXT, -- the day after the last
        CHECK (iif(starts IS NULL, ends IS NULL AND first_day IS NOT NULL AND end_day > first_day,
            ends >= starts AND first_day IS NULL AND end_day IS NULL))
    ) STRICT;
    CREATE INDEX calendar_event_calendar ON calendar_event (calendar);

    -- Who an event is for, as a parent said. It stays when the events come anew.
    CREATE TABLE calendar_choice (
        event TEXT PRIMARY KEY, -- one event, or a series
        series TEXT NOT NULL,
        calendar TEXT NOT NULL REFERENCES calendar (id) ON DELETE CASCADE,
        children TEXT NOT NULL, -- a JSON list
        seen INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX calendar_choice_series ON calendar_choice (series);

    CREATE TABLE calendar_added (at INTEGER NOT NULL) STRICT;
", "
    -- The parent who added this link. Older ones don't say.
    ALTER TABLE calendar ADD COLUMN maker TEXT REFERENCES adult (id);
"];

pub fn read(look: &Look, caller: &Caller, wanted: CalendarRead) -> Result<Answer, Fault> {
    match wanted {
        CalendarRead::GetCalendar { query } => {
            let (from, to) = (query.from, query.to);
            if to <= from || to > add_days(from, MOST_DAYS) {
                return refuse(400, "bad_range", "Ask for 1 to 42 days, from before to.");
            }
            let mut shown = calendars(look, None)?;
            shown.retain(|one| one.show_on_display || !caller.is_wall());
            let old = |one: &&Calendar| one.old_at <= look.now.at.0;
            let outdated = shown.iter().filter(old).map(|one| OutdatedCalendar {
                calendar: one.reference(),
                last_sync_at: one.last_sync_at,
            });
            Ok(CalendarResponse {
                outdated: outdated.collect(),
                events: events(look, |child| caller.may_act_for(child), &shown, (from, to))?,
            })
            .and_then(|all| ok(&all))
        }
        CalendarRead::GetCalendarEvent { event_id } => {
            let (event, recurring) = event(look, caller, event_id)?;
            ok(&CalendarEventDetail {
                all_day: event.all_day,
                calendar: event.calendar,
                children: event.children,
                description: None,
                end: event.end,
                id: event.id,
                location: None,
                recurring,
                series_id: event.series_id,
                start: event.start,
                status: match event.status {
                    CalendarEventStatus::Confirmed => CalendarEventDetailStatus::Confirmed,
                    CalendarEventStatus::Tentative => CalendarEventDetailStatus::Tentative,
                },
                title: event.title,
            })
        }
        CalendarRead::ListCalendars => {
            let all = calendars(look, None)?;
            ok(&CalendarList {
                calendars: all.iter().map(|one| one.source(look)).collect(),
            })
        }
        // These need more than a look: `google.rs` answers them before anybody gets here.
        CalendarRead::GoogleCallback { .. }
        | CalendarRead::ListGoogleConnections
        | CalendarRead::ListGoogleCalendars { .. } => must(None),
    }
}

pub fn change(change: &Change, caller: &Caller, wanted: CalendarChange) -> Result<Answer, Fault> {
    let answer = match wanted {
        CalendarChange::AssignEventChildren { event_id, body } => {
            let (before, _) = event(change, caller, event_id)?;
            for child in &body.children {
                people::live_child(change, *child)?;
            }
            let series = before.series_id;
            let whose = match body.scope {
                AssignChildrenScope::Occurrence => event_id,
                AssignChildrenScope::Series => {
                    change.run(
                        "DELETE FROM calendar_choice WHERE series = ?1->>'series'",
                        json!({"series": series}),
                    )?;
                    series
                }
            };
            change.run(
                "INSERT OR REPLACE INTO calendar_choice (event, series, calendar, children, seen)
                 VALUES (?1->>'event', ?1->>'series', ?1->>'calendar', ?1->>'children', ?1->>'now')",
                json!({
                    "event": whose, "series": series, "calendar": before.calendar.id,
                    "children": body.children, "now": change.now.at.0,
                }),
            )?;
            jobs::clean_up_daily(change)?;
            ok(&event(change, caller, event_id)?.0)
        }
        CalendarChange::AddCalendarLink { body } => add_link(change, caller, &body),
        CalendarChange::AddHouseCalendar { body } => add_house(change, &body),
        CalendarChange::UpdateCalendar { calendar_id, body } => {
            if calendar(change, calendar_id)?.version != body.expected_version {
                return Err(stale("calendar"));
            }
            change.run(
                "UPDATE calendar SET name = ?1->>'name', color = ?1->>'color', shown = ?1->>'shown',
                    version = version + 1
                 WHERE id = ?1->>'id'",
                json!({
                    "id": calendar_id, "name": body.name.trim(), "color": body.color,
                    "shown": body.show_on_display,
                }),
            )?;
            ok(&calendar(change, calendar_id)?.source(change))
        }
        CalendarChange::RemoveCalendar { calendar_id, query } => {
            if calendar(change, calendar_id)?.version != query.expected_version {
                return Err(stale("calendar"));
            }
            change.run(
                "DELETE FROM calendar WHERE id = ?1->>'id'",
                json!({"id": calendar_id}),
            )?;
            nothing()
        }
        CalendarChange::ReplaceHouseEvents { body } => return replace(change, &body),
        CalendarChange::ConnectGoogle
        | CalendarChange::DisconnectGoogle { .. }
        | CalendarChange::FollowGoogleCalendar { .. } => {
            return google::change(change, caller, wanted);
        }
    };
    change.tell(Topic::Calendar, None);
    answer
}

fn add_link(change: &Change, caller: &Caller, body: &NewCalendarLink) -> Result<Answer, Fault> {
    let Some(link) = feed::address(&body.url) else {
        let words = "Paste a calendar link that starts with https:// or webcal://.";
        return refuse(422, "invalid_link", words);
    };
    let all = room_for_one(change)?;
    let seal = change.seal("calendar")?;
    for one in &all {
        let Some(sealed) = &one.link else { continue };
        if seal.open_text(&one.id.to_string(), sealed)? == link.as_str() {
            return exists();
        }
    }
    let now = change.now.at;
    change.run(
        "DELETE FROM calendar_added WHERE at <= ?1->>'then'",
        json!({"then": (now + -60 * 60).0}),
    )?;
    let added: Vec<i64> = change.rows(
        "SELECT CAST(at AS TEXT) AS json FROM calendar_added",
        json!({}),
    )?;
    if added.len() >= LINKS_AN_HOUR {
        let words = "That was a lot of calendars. Try again in an hour.";
        return refuse(429, "too_many_requests", words);
    }
    change.run(
        "INSERT INTO calendar_added (at) VALUES (?1->>'now')",
        json!({"now": now.0}),
    )?;
    let id = change.new_id()?;
    let sealed = seal.close_text(&id.to_string(), link.as_str())?;
    add(
        change,
        id,
        json!({
            "provider": CalendarSourceProvider::Ics, "link": sealed, "maker": caller.adult, "name": body.name.trim(),
            "color": body.color, "shown": body.show_on_display,
        }),
    )?;
    change.later(jobs::Kind::FetchCalendar, &id.to_string(), now)?;
    created(&source(change, id)?)
}

fn add_house(change: &Change, body: &NewHouseCalendar) -> Result<Answer, Fault> {
    let all = room_for_one(change)?;
    if all
        .iter()
        .any(|one| one.house_key.as_ref() == Some(&body.key))
    {
        return exists();
    }
    let id = change.new_id()?;
    add(
        change,
        id,
        json!({
            "provider": CalendarSourceProvider::House, "key": body.key, "name": body.name.trim(),
            "color": body.color, "shown": body.show_on_display,
        }),
    )?;
    created(&source(change, id)?)
}

pub fn exists<T>() -> Result<T, Fault> {
    refuse(
        409,
        "calendar_exists",
        "Your family already has that calendar.",
    )
}

pub fn room_for_one(look: &Look) -> Result<Vec<Calendar>, Fault> {
    let all = calendars(look, None)?;
    if all.len() >= MOST_CALENDARS {
        let words = "Your family has 50 calendars. Remove one to add another.";
        return refuse(422, "too_many_calendars", words);
    }
    Ok(all)
}

pub fn add(change: &Change, id: Uuid, row: serde_json::Value) -> Result<(), Fault> {
    change.run(
        "INSERT INTO calendar (id, provider, link, maker, house_key, name, color, shown, created)
         VALUES (?1->>'id', ?1->>'$.row.provider', ?1->>'$.row.link', ?1->>'$.row.maker', ?1->>'$.row.key',
            ?1->>'$.row.name', ?1->>'$.row.color', ?1->>'$.row.shown', ?1->>'now')",
        json!({"id": id, "row": row, "now": change.now.at.0}),
    )?;
    change.later(
        jobs::Kind::CalendarOld,
        &id.to_string(),
        change.now.at + OLD_S,
    )
}

/// The links that this parent added go, with their events.
pub fn remove_links_of(change: &Change, adult: Uuid) -> Result<(), Fault> {
    change.run(
        "DELETE FROM calendar WHERE maker = ?1->>'adult'",
        json!({"adult": adult}),
    )?;
    change.tell(Topic::Calendar, None);
    Ok(())
}

/// One of them, as the calendars screen has it.
pub fn source(look: &Look, id: Uuid) -> Result<CalendarSource, Fault> {
    Ok(calendar(look, id)?.source(look))
}

#[derive(Deserialize)]
pub struct Calendar {
    id: Uuid,
    provider: CalendarSourceProvider,
    link: Option<String>,
    house_key: Option<String>,
    google: Option<Followed>,
    made_by: Option<Maker>,
    name: String,
    color: ProfileColor,
    show_on_display: bool,
    version: i64,
    last_sync_at: Option<Timestamp>,
    error: Option<CalendarErrorCode>,
    fails: u32,
    /// From when on its events may be old.
    old_at: i64,
}

impl Calendar {
    fn reference(&self) -> api::types::CalendarRef {
        api::types::CalendarRef {
            color: self.color,
            id: self.id,
            name: self.name.clone(),
        }
    }

    fn source(&self, look: &Look) -> CalendarSource {
        use api::types::CalendarSourceStatus as Status;
        let silent = self.house_key.is_some() && self.old_at <= look.now.at.0;
        let refused = self.google.as_ref().is_some_and(|google| google.refused);
        CalendarSource {
            color: self.color,
            error: refused
                .then_some(CalendarErrorCode::TokenExpired)
                .or(self.error)
                .or(silent.then_some(CalendarErrorCode::HouseSilent)),
            google_connection_id: self.google.as_ref().map(|google| google.account),
            house_key: self.house_key.clone(),
            id: self.id,
            last_sync_at: self.last_sync_at,
            made_by: self.made_by.clone(),
            name: self.name.clone(),
            provider: self.provider,
            show_on_display: self.show_on_display,
            status: if refused {
                Status::NeedsReauth
            } else if self.fails > 0 || silent {
                Status::Error
            } else {
                Status::Ok
            },
            version: self.version,
        }
    }
}

fn calendar(look: &Look, id: Uuid) -> Result<Calendar, Fault> {
    calendars(look, Some(id))?.pop().ok_or_else(not_found)
}

/// One of them or all, by name.
fn calendars(look: &Look, only: Option<Uuid>) -> Result<Vec<Calendar>, Fault> {
    look.rows(
        "SELECT json_object('id', id, 'provider', provider, 'link', link, 'house_key', house_key, 'name', name,
            'google', json((SELECT json_object('account', account, 'google_id', google_id,
                    'refused', json(iif(refused, 'true', 'false')))
                FROM google_calendar JOIN google_account ON google_account.id = account
                WHERE google_calendar.calendar = calendar.id)),
            'made_by', json((SELECT json_object('id', adult.id, 'name', adult.name) FROM adult WHERE adult.id = maker)),
            'color', color, 'show_on_display', json(iif(shown, 'true', 'false')), 'version', version,
            'last_sync_at', strftime('%FT%TZ', synced, 'unixepoch'), 'error', error, 'fails', fails,
            'old_at', coalesce(synced, created) + ?1->>'old') AS json
         FROM calendar WHERE id = coalesce(?1->>'only', id) ORDER BY name COLLATE NOCASE, rowid",
        json!({"only": only, "old": OLD_S}),
    )
}

/// An event as it is stored.
#[derive(Clone, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
struct Row {
    id: Uuid,
    calendar: Uuid,
    series: Uuid,
    repeats: i64,
    title: Option<String>,
    tentative: i64,
    starts: Option<i64>,
    ends: Option<i64>,
    first_day: Option<Date>,
    end_day: Option<Date>,
}

impl Row {
    /// The same event gets the same IDs each time it comes, so what a parent said about it stays.
    fn new(calendar: Uuid, event: &ics::Event) -> Self {
        let id = |of: Uuid, name: &str| Uuid::new_v5(&of, name.as_bytes());
        let series = id(calendar, &event.uid);
        let time = event.time.map(|time| match time {
            When::Day(day) => day.to_string(),
            When::At(at) => at.0.to_string(),
        });
        let (starts, ends, first_day, end_day) = match event.span {
            Span::Time(start, end) => (Some(start.0), Some(end.0), None, None),
            Span::Days(start, end) => (None, None, Some(start), Some(end)),
        };
        Self {
            id: id(series, &time.unwrap_or_default()),
            calendar,
            series,
            repeats: event.time.is_some().into(),
            title: event.title.clone(),
            tentative: event.tentative.into(),
            starts,
            ends,
            first_day,
            end_day,
        }
    }

    fn span(&self) -> Option<Span> {
        let time = self.starts.zip(self.ends);
        let time = time.map(|(start, end)| Span::Time(Moment(start), Moment(end)));
        time.or(self
            .first_day
            .zip(self.end_day)
            .map(|(start, end)| Span::Days(start, end)))
    }
}

fn rows(look: &Look, calendar: Option<Uuid>) -> Result<Vec<Row>, Fault> {
    look.rows(
        "SELECT json_object('id', id, 'calendar', calendar, 'series', series, 'repeats', repeats, 'title', title,
            'tentative', tentative, 'starts', starts, 'ends', ends, 'first_day', first_day, 'end_day', end_day) AS json
         FROM calendar_event WHERE calendar = coalesce(?1->>'calendar', calendar) ORDER BY id",
        json!({"calendar": calendar}),
    )
}

/// What of these calendars is on, as the contract has it: by start, and whole days first.
fn events(
    look: &Look,
    sees: impl Fn(Uuid) -> bool,
    calendars: &[Calendar],
    (from, to): (Date, Date),
) -> Result<Vec<CalendarEvent>, Fault> {
    let zone = &look.now.zone;
    let choices = Choices::load(look, sees)?;
    let mut events = Vec::new();
    for row in rows(look, None)? {
        let on = row.span().is_some_and(|span| span.touches(from, to, zone));
        if let Some(calendar) = calendars.iter().find(|one| on && one.id == row.calendar) {
            events.push(choices.event(calendar, row, zone)?);
        }
    }
    events.sort_by_cached_key(|one| {
        let day = one.start.get(..10).unwrap_or_default().to_owned();
        let title = one.title.as_deref().unwrap_or_default().to_lowercase();
        (day, !one.all_day, one.start.clone(), title)
    });
    Ok(events)
}

/// What a parent sees from one day until before another, of the calendars that the wall shows too. For the AI
/// service: a calendar that a family keeps off the wall isn't sent.
pub fn between_on_wall(look: &Look, days: (Date, Date)) -> Result<Vec<CalendarEvent>, Fault> {
    let mut shown = calendars(look, None)?;
    shown.retain(|one| one.show_on_display);
    events(look, |_| true, &shown, days)
}

/// One event, and whether it repeats.
fn event(look: &Look, caller: &Caller, id: Uuid) -> Result<(CalendarEvent, bool), Fault> {
    let all = rows(look, None)?;
    let row = all.iter().find(|row| row.id == id).ok_or_else(not_found)?;
    // The house doesn't say so, but it sends each time that something repeats.
    let more = all
        .iter()
        .any(|one| one.series == row.series && one.id != id);
    let recurring = row.repeats == 1 || more;
    let calendar = calendar(look, row.calendar)?;
    let choices = Choices::load(look, |child| caller.may_act_for(child))?;
    let event = choices.event(&calendar, row.clone(), &look.now.zone)?;
    Ok((event, recurring))
}

/// Who each event or series is for, of the children that the caller sees.
struct Choices(BTreeMap<Uuid, Vec<Uuid>>);

impl Choices {
    fn load(look: &Look, sees: impl Fn(Uuid) -> bool) -> Result<Self, Fault> {
        let children = people::children(look, None)?.into_iter();
        let here = children.filter(|child| !child.archived && sees(child.id));
        let here: BTreeSet<Uuid> = here.map(|child| child.id).collect();
        let mut all: Vec<(Uuid, Vec<Uuid>)> = look.rows(
            "SELECT json_array(event, json(children)) AS json FROM calendar_choice",
            json!({}),
        )?;
        for (_, children) in &mut all {
            children.retain(|child| here.contains(child));
        }
        Ok(Self(all.into_iter().collect()))
    }

    fn event(&self, of: &Calendar, row: Row, zone: &TimeZone) -> Result<CalendarEvent, Fault> {
        let children = self.0.get(&row.id).or_else(|| self.0.get(&row.series));
        let time = |at: Moment| {
            let at = Timestamp::from_second(at.0).ok()?;
            let (sign, ahead) = match zone.to_offset(at).seconds() {
                ahead @ 0.. => ('+', ahead),
                behind => ('-', -behind),
            };
            let time = zone.to_datetime(at).strftime("%FT%T");
            Some(format!(
                "{time}{sign}{:02}:{:02}",
                ahead / 3600,
                ahead / 60 % 60
            ))
        };
        let (start, end) = match must(row.span())? {
            Span::Days(start, end) => (start.to_string(), end.to_string()),
            Span::Time(start, end) => (must(time(start))?, must(time(end))?),
        };
        Ok(CalendarEvent {
            all_day: row.first_day.is_some(),
            calendar: of.reference(),
            children: children.cloned().unwrap_or_default(),
            end,
            id: row.id,
            location: None,
            series_id: row.series,
            start,
            status: if row.tentative == 1 {
                CalendarEventStatus::Tentative
            } else {
                CalendarEventStatus::Confirmed
            },
            title: row.title,
        })
    }
}

/// The house sends what is on from one day to another.
fn replace(change: &Change, body: &HouseEvents) -> Result<Answer, Fault> {
    let all = calendars(change, None)?;
    let sent = |one: &&Calendar| one.house_key.as_ref() == Some(&body.calendar);
    let Some(calendar) = all.iter().find(sent) else {
        // The same for one that isn't the house's: it learns nothing about the others.
        let words = format!("No calendar with that key. A parent adds it in {APP_NAME} first.");
        return refuse(404, "unknown_calendar", words);
    };
    let today = change.now.today();
    let (from, to) = (body.from, body.to);
    let last = add_days(from, MOST_DAYS).min(add_days(today, AHEAD_DAYS));
    if from < add_days(today, -1) || to <= from || to > last {
        let words = "Send up to 42 days, from yesterday at the earliest to three months ahead.";
        return refuse(422, "invalid_span", words);
    }
    let timed = body.timed.iter().map(|one| {
        let (start, end) = (one.start.as_second(), one.end.as_second());
        let span = Span::Time(Moment(start), Moment(end));
        (
            &one.uid,
            &one.title,
            start <= end,
            When::At(Moment(start)),
            span,
        )
    });
    let whole = body.all_day.iter().map(|one| {
        let span = Span::Days(one.start, one.end);
        (
            &one.uid,
            &one.title,
            one.start < one.end,
            When::Day(one.start),
            span,
        )
    });
    let zone = &change.now.zone;
    let mut rows: BTreeMap<Uuid, Row> = BTreeMap::new();
    for (uid, title, forward, time, span) in timed.chain(whole) {
        let event = ics::Event {
            uid: uid.clone(),
            time: Some(time),
            span,
            title: title
                .as_deref()
                .map(str::trim)
                .filter(|title| !title.is_empty())
                .map(Into::into),
            tentative: false,
        };
        let row = Row {
            repeats: 0, // it doesn't say
            ..Row::new(calendar.id, &event)
        };
        if !forward || !span.touches(from, to, zone) || rows.insert(row.id, row).is_some() {
            let words =
                "Each event has to be on these days, end after it starts, and be there once.";
            return refuse(422, "invalid_event", words);
        }
    }
    let before = self::rows(change, Some(calendar.id))?;
    let other = |row: &Row| !row.span().is_some_and(|span| span.touches(from, to, zone));
    for row in before.iter().filter(|row| other(row)) {
        rows.entry(row.id).or_insert_with(|| row.clone());
    }
    store(
        change,
        calendar,
        &before,
        rows.into_values().collect(),
        false,
    )?;
    nothing()
}

/// Puts these events in the place of those before, and says so if anybody can see a difference.
fn store(
    change: &Change,
    calendar: &Calendar,
    before: &[Row],
    mut rows: Vec<Row>,
    too_much: bool,
) -> Result<(), Fault> {
    let error = too_much.then_some(CalendarErrorCode::TooManyEvents);
    let was_fine = calendar.error == error && calendar.fails == 0;
    let was_new = calendar.last_sync_at.is_some() && calendar.old_at > change.now.at.0;
    rows.sort_by_key(|row| row.id);
    if rows != before {
        change.run(
            "DELETE FROM calendar_event WHERE calendar = ?1->>'id'",
            json!({"id": calendar.id}),
        )?;
        // In parts, because SQLite takes 2 MB at once.
        for rows in rows.chunks(200) {
            change.run(
                "INSERT INTO calendar_event (id, calendar, series, repeats, title, tentative, starts, ends, first_day, end_day)
                 SELECT value->>'id', value->>'calendar', value->>'series', value->>'repeats', value->>'title',
                    value->>'tentative', value->>'starts', value->>'ends', value->>'first_day', value->>'end_day'
                 FROM json_each(?1->'rows')",
                json!({"rows": rows}),
            )?;
        }
    }
    if rows != before || !was_fine || !was_new {
        change.tell(Topic::Calendar, None);
    }
    change.run(
        "UPDATE calendar SET synced = ?1->>'now', error = ?1->>'error', fails = 0 WHERE id = ?1->>'id'",
        json!({"id": calendar.id, "now": change.now.at.0, "error": error}),
    )?;
    jobs::clean_up_daily(change)?;
    change.later(
        jobs::Kind::CalendarOld,
        &calendar.id.to_string(),
        change.now.at + OLD_S,
    )
}

/// The job: fetches a link or asks Google, and puts off the next time. How it went is stored in
/// either case, so an error here is ours alone.
pub async fn fetch(household: &Household, key: &str) -> Result<(), Fault> {
    let id: Uuid = must(key.parse().ok())?;
    let now = household.now()?;
    let found = calendars(&Look::new(&household.store, &now), Some(id))?.pop();
    let days = |now: &Now| (add_days(now.today(), -1), add_days(now.today(), AHEAD_DAYS));
    let read = match found.map(|one| (one.link, one.google)) {
        Some((Some(link), _)) => {
            let link = household.seal("calendar")?.open_text(key, &link)?;
            let file = feed::fetch(&link).await?;
            let now = household.now()?;
            let (from, to) = days(&now);
            file.and_then(|file| {
                ics::read(&file, &now.zone, from, to).ok_or(CalendarErrorCode::InvalidCalendar)
            })
        }
        // Once a parent has connected the account again, `google.rs` has this done at once.
        Some((_, Some(google))) if !google.refused => {
            google::events(household, &google, &now, days(&now)).await?
        }
        _ => return Ok(()), // a parent removed it
    };

    let now = household.now()?;
    household.change(&now, |change| {
        // It may be gone by now, or have another name.
        let Some(calendar) = calendars(change, Some(id))?.pop() else {
            return Ok(());
        };
        let next = match read {
            Ok(read) => {
                let rows = read.events.iter().map(|event| Row::new(id, event));
                // The same twice, such as an event that was moved onto another, is one.
                let rows: BTreeMap<Uuid, Row> = rows.map(|row| (row.id, row)).collect();
                let before = self::rows(change, Some(id))?;
                store(change, &calendar, &before, rows.into_values().collect(), read.too_much)?;
                EVERY_S
            }
            Err(why) => {
                if calendar.error != Some(why) {
                    change.tell(Topic::Calendar, None);
                }
                change.run(
                    "UPDATE calendar SET error = ?1->>'why', fails = fails + 1 WHERE id = ?1->>'id'",
                    json!({"id": id, "why": why}),
                )?;
                let wait = AGAIN_S.saturating_mul(2_i64.saturating_pow(calendar.fails));
                if why == CalendarErrorCode::TokenExpired {
                    return Ok(()); // it is up to a parent now
                }
                wait.min(AGAIN_AT_MOST_S)
            }
        };
        change.later(jobs::Kind::FetchCalendar, key, change.now.at + next)
    })
}

/// The job for when nothing came for hours: the walls say that these events may be old.
pub fn old(change: &Change, key: &str) -> Result<(), Fault> {
    let there: Option<String> = change.one(
        "SELECT json_quote(id) AS json FROM calendar WHERE id = ?1->>'id'",
        json!({"id": key}),
    )?;
    if there.is_some() {
        change.tell(Topic::Calendar, None);
    }
    Ok(())
}

/// Part of the daily cleanup: nothing from before yesterday stays.
pub fn clean(change: &Change) -> Result<(), Fault> {
    let now = change.now.at.0;
    let yesterday = add_days(change.now.today(), -1);
    let start = rules::day::start_of(yesterday, &change.now.zone).0;
    change.run(
        "DELETE FROM calendar_event WHERE ends < ?1->>'start' OR end_day <= ?1->>'yesterday'",
        json!({"start": start, "yesterday": yesterday}),
    )?;
    change.run(
        "UPDATE calendar_choice SET seen = ?1->>'now' WHERE series IN (SELECT series FROM calendar_event)",
        json!({"now": now}),
    )?;
    change.run(
        "DELETE FROM calendar_choice WHERE seen < ?1->>'then'",
        json!({"then": now - KEEP_CHOICE_S}),
    )
}
