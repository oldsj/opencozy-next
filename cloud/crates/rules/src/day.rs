//! The household's day: dates, times of day and daily windows in its time zone. Everything that asks
//! "which day is it" or "is this within the allowed hours" uses this, so all of it agrees when the
//! clocks change:
//!
//! - A time that doesn't exist (skipped when clocks go forward) keeps the offset from before the
//!   gap: 02:30 on that day in New York is 03:30.
//! - A time that happens twice (when clocks go back) means the first one.
//! - A day runs from its start to the next day's start, so it can be 23 or 25 hours long.

use std::fmt;
use std::ops::{Add, Sub};

use jiff::civil::{Date, DateTime, Time, Weekday};
use jiff::tz::TimeZone;
use jiff::{SignedDuration, Timestamp};
use uuid::Uuid;

use crate::Refusal;

/// A moment, in whole seconds since 1970. Everything here counts in whole seconds, so nothing is
/// ever rounded.
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Hash)]
pub struct Moment(pub i64);

impl Moment {
    /// The second that a time in milliseconds, such as a Worker's clock, falls in.
    pub fn from_millis(millis: i64) -> Self {
        Self(millis.div_euclid(1000))
    }

    fn timestamp(self) -> Timestamp {
        let end = if self.0 < 0 {
            Timestamp::MIN
        } else {
            Timestamp::MAX
        };
        Timestamp::from_second(self.0).unwrap_or(end)
    }

    fn local(self, zone: &TimeZone) -> DateTime {
        zone.to_datetime(self.timestamp())
    }

    /// "8:00 AM", for messages.
    pub(crate) fn clock_time(self, zone: &TimeZone) -> String {
        self.local(zone).strftime("%-I:%M %p").to_string()
    }
}

impl Add<i64> for Moment {
    type Output = Self;
    fn add(self, seconds: i64) -> Self {
        Self(self.0.saturating_add(seconds))
    }
}

/// The seconds from one moment to another.
impl Sub for Moment {
    type Output = i64;
    fn sub(self, earlier: Self) -> i64 {
        self.0.saturating_sub(earlier.0)
    }
}

/// When a change happens, and what the household's calendar says about it.
#[derive(Clone, Debug, PartialEq)]
pub struct Now {
    pub at: Moment,
    pub zone: TimeZone,
    /// The household's first day here. Nothing dated earlier can be ticked, approved or paid,
    /// because it may have been paid where the household was before.
    pub first_day: Date,
}

impl Now {
    pub fn today(&self) -> Date {
        date_of(self.at, &self.zone)
    }

    /// "8:00 AM", "8:00 AM tomorrow" or "8:00 AM on Friday", for messages.
    pub(crate) fn when(&self, at: Moment) -> String {
        let time = at.clock_time(&self.zone);
        let date = date_of(at, &self.zone);
        if date <= self.today() {
            time
        } else if date == add_days(self.today(), 1) {
            format!("{time} tomorrow")
        } else {
            format!("{time} on {}", date.strftime("%A"))
        }
    }
}

/// A household's time zone, by its full name, such as "America/New_York" or "UTC".
pub fn zone(name: &str) -> Option<TimeZone> {
    if name != "UTC" && !name.contains('/') {
        return None; // an old abbreviation, such as EST
    }
    TimeZone::get(name).ok().filter(|zone| !zone.is_unknown())
}

/// The household's date at a moment.
pub fn date_of(at: Moment, zone: &TimeZone) -> Date {
    at.local(zone).date()
}

pub fn add_days(date: Date, days: i64) -> Date {
    date.saturating_add(SignedDuration::from_hours(24 * days))
}

/// The first moment of a day. The day ends where the next one starts.
pub fn start_of(date: Date, zone: &TimeZone) -> Moment {
    at(date, TimeOfDay(0), zone)
}

/// How many seconds of a span are on each of the household's days, without those that have none.
pub fn by_day(from: Moment, to: Moment, zone: &TimeZone) -> Vec<(Date, i64)> {
    let (mut from, mut day, mut days) = (from, date_of(from, zone), Vec::new());
    while from < to {
        let next = add_days(day, 1);
        let end = start_of(next, zone).clamp(from, to);
        if end > from {
            days.push((day, end - from));
        }
        (from, day) = (end, next);
    }
    days
}

/// The moment a day has a time of day.
pub fn at(date: Date, time: TimeOfDay, zone: &TimeZone) -> Moment {
    let minutes = SignedDuration::from_mins(time.0.into());
    let wall = date.to_datetime(Time::midnight()).saturating_add(minutes);
    // "Compatible" is the pair of rules above for skipped and repeated times. It fails only at the
    // end of the year 9999.
    let found = zone.to_ambiguous_timestamp(wall).compatible();
    Moment(found.unwrap_or(Timestamp::MAX).as_second())
}

/// The ID of a chore or routine on one day, made from the two. Whoever works it out gets the same
/// one. They are stored: a change here would orphan every one of them.
pub fn occurrence_id(task: Uuid, day: Date) -> Uuid {
    const NAMESPACE: Uuid = Uuid::from_u128(0x6f1c2a52_6b0e_4c1e_9d63_3d1f0f7b2a10);
    let name = [task.as_bytes(), day.to_string().as_bytes()].concat();
    Uuid::new_v5(&NAMESPACE, &name)
}

/// A time of day, from 00:00 to 24:00 (the end of the day).
#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord)]
pub struct TimeOfDay(u16); // minutes after midnight

impl TimeOfDay {
    const MIDNIGHT: Self = Self(24 * 60);

    /// Reads HH:MM.
    pub fn parse(text: &str) -> Option<Self> {
        let two = |digits: &str| -> Option<u16> {
            let plain = digits.len() == 2 && digits.bytes().all(|b| b.is_ascii_digit());
            if plain { digits.parse().ok() } else { None }
        };
        let (hours, minutes) = text.split_once(':')?;
        let (hours, minutes) = (two(hours)?, two(minutes)?);
        let time = Self(hours * 60 + minutes);
        (minutes < 60 && time <= Self::MIDNIGHT).then_some(time)
    }
}

impl fmt::Display for TimeOfDay {
    fn fmt(&self, f: &mut fmt::Formatter) -> fmt::Result {
        write!(f, "{:02}:{:02}", self.0 / 60, self.0 % 60)
    }
}

/// Days of the week, as the database and the API have them: Sunday is 1, Monday 2, Tuesday 4, up to
/// Saturday 64, added together.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Weekdays(pub u8);

impl Weekdays {
    pub const EVERY: Self = Self(127);

    pub fn has(self, date: Date) -> bool {
        self.0 & (1 << date.weekday().to_sunday_zero_offset()) != 0
    }
}

/// The days a chore is on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Days {
    Weekly(Weekdays),
    /// One date: "do this on Saturday". One that was missed can still be done, on any later day, but
    /// always for its own date (`day_for`). A parent who moves it to another date asks for it again: it
    /// pays once for each date.
    Once(Date),
}

impl Days {
    pub fn has(self, date: Date) -> bool {
        match self {
            Self::Weekly(days) => days.has(date),
            Self::Once(day) => day == date,
        }
    }

    /// The day that a tick counts for when it names this one: the same, but from its date on always the
    /// date of a chore that has one. So it is the same occurrence however late it is done. A day before
    /// the date, or one to come, stays as it is and is refused: such a tick was meant for a date from
    /// before a parent moved the chore.
    pub fn day_for(self, named: Date, today: Date) -> Date {
        match self {
            Self::Once(date) if date <= named && named <= today => date,
            _ => named,
        }
    }
}

/// A daily span of local time. The start is inside it and the end isn't. An end before the start is
/// on the next day.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Window {
    pub from: TimeOfDay,
    pub to: TimeOfDay,
}

impl Window {
    /// The span that starts on a date.
    pub fn on(self, date: Date, zone: &TimeZone) -> (Moment, Moment) {
        let last = if self.to > self.from {
            date
        } else {
            add_days(date, 1)
        };
        (at(date, self.from, zone), at(last, self.to, zone))
    }
}

/// When a child may start their own screen time: one window for school nights (Sunday to Thursday,
/// the days before a school day) and one for weekends (Friday and Saturday).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct AllowedHours {
    school_night: Window,
    weekend: Window,
}

/// Where a moment falls against allowed hours.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum HoursNow {
    Open { closes: Moment },
    Closed { opens: Moment },
}

impl AllowedHours {
    /// Each window starts before it ends, on the same day.
    pub fn new(school_night: Window, weekend: Window) -> Result<Self, Refusal> {
        let good = |w: Window| w.from < w.to && w.to < TimeOfDay::MIDNIGHT;
        if good(school_night) && good(weekend) {
            Ok(Self {
                school_night,
                weekend,
            })
        } else {
            Err(Refusal::InvalidHours)
        }
    }

    fn on(&self, date: Date, zone: &TimeZone) -> (Moment, Moment) {
        let weekend = matches!(date.weekday(), Weekday::Friday | Weekday::Saturday);
        if weekend {
            self.weekend
        } else {
            self.school_night
        }
        .on(date, zone)
    }

    pub fn status(&self, now: &Now) -> HoursNow {
        let today = now.today();
        let (opens, closes) = self.on(today, &now.zone);
        if now.at < opens {
            HoursNow::Closed { opens }
        } else if now.at < closes {
            HoursNow::Open { closes }
        } else {
            let (opens, _) = self.on(add_days(today, 1), &now.zone);
            HoursNow::Closed { opens }
        }
    }
}

/// When a parent's "all day" ends: with today's allowed hours if that is still ahead, otherwise at
/// midnight.
pub fn all_day_end(hours: Option<&AllowedHours>, now: &Now) -> Moment {
    let today = now.today();
    let closes = hours.map(|h| h.on(today, &now.zone).1);
    let midnight = start_of(add_days(today, 1), &now.zone);
    closes.filter(|closes| *closes > now.at).unwrap_or(midnight)
}

/// A TV's daily window when it is simply on for everyone: nobody is asked who is watching and
/// nobody's time runs. A window that crosses midnight belongs to the day it starts on.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct OpenHours {
    window: Window,
    days: Weekdays,
}

impl OpenHours {
    /// The start and end differ, from 00:00 to 23:59, on at least one day of the week.
    pub fn new(from: TimeOfDay, to: TimeOfDay, days: Weekdays) -> Result<Self, Refusal> {
        let in_day = from < TimeOfDay::MIDNIGHT && to < TimeOfDay::MIDNIGHT;
        if in_day && from != to && (1..=Weekdays::EVERY.0).contains(&days.0) {
            Ok(Self {
                window: Window { from, to },
                days,
            })
        } else {
            Err(Refusal::InvalidOpenHours)
        }
    }

    /// When the window that is open at a moment closes.
    pub fn closes(&self, at: Moment, zone: &TimeZone) -> Option<Moment> {
        let today = date_of(at, zone);
        [add_days(today, -1), today]
            .into_iter()
            .filter(|date| self.days.has(*date))
            .map(|date| self.window.on(date, zone))
            .find(|(opens, closes)| *opens <= at && at < *closes)
            .map(|(_, closes)| closes)
    }

    /// When the next window after a moment opens.
    pub fn next(&self, at: Moment, zone: &TimeZone) -> Option<Moment> {
        let today = date_of(at, zone);
        (0..=8)
            .map(|days| add_days(today, days))
            .filter(|date| self.days.has(*date))
            .map(|date| self.window.on(date, zone).0)
            .find(|opens| *opens > at)
    }
}
