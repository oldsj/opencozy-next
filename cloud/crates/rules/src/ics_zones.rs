//! Where a time in a calendar file is meant. Most files name zones as everybody does
//! (`America/New_York`), Outlook and Exchange have names of their own, and a file can define its own.

use std::collections::BTreeMap;

use jiff::civil::DateTime;
use jiff::tz::{Offset, TimeZone};

use crate::ics::{Component, Property, find};

/// The names Windows has, as in the Unicode project's `windowsZones.xml`. The common ones: for the others
/// there is what the file says.
const WINDOWS: &[(&str, &str)] = &[
    ("AUS Eastern Standard Time", "Australia/Sydney"),
    ("Alaskan Standard Time", "America/Anchorage"),
    ("Arabian Standard Time", "Asia/Dubai"),
    ("Argentina Standard Time", "America/Buenos_Aires"),
    ("Atlantic Standard Time", "America/Halifax"),
    ("Canada Central Standard Time", "America/Regina"),
    ("Central America Standard Time", "America/Guatemala"),
    ("Central Europe Standard Time", "Europe/Budapest"),
    ("Central European Standard Time", "Europe/Warsaw"),
    ("Central Standard Time", "America/Chicago"),
    ("Central Standard Time (Mexico)", "America/Mexico_City"),
    ("China Standard Time", "Asia/Shanghai"),
    ("E. Australia Standard Time", "Australia/Brisbane"),
    ("E. South America Standard Time", "America/Sao_Paulo"),
    ("Eastern Standard Time", "America/New_York"),
    ("FLE Standard Time", "Europe/Kiev"),
    ("GMT Standard Time", "Europe/London"),
    ("GTB Standard Time", "Europe/Bucharest"),
    ("Greenwich Standard Time", "Atlantic/Reykjavik"),
    ("Hawaiian Standard Time", "Pacific/Honolulu"),
    ("India Standard Time", "Asia/Calcutta"),
    ("Israel Standard Time", "Asia/Jerusalem"),
    ("Korea Standard Time", "Asia/Seoul"),
    ("Mountain Standard Time", "America/Denver"),
    ("New Zealand Standard Time", "Pacific/Auckland"),
    ("Newfoundland Standard Time", "America/St_Johns"),
    ("Pacific Standard Time", "America/Los_Angeles"),
    ("Romance Standard Time", "Europe/Paris"),
    ("Russian Standard Time", "Europe/Moscow"),
    ("SA Pacific Standard Time", "America/Bogota"),
    ("Singapore Standard Time", "Asia/Singapore"),
    ("South Africa Standard Time", "Africa/Johannesburg"),
    ("Tokyo Standard Time", "Asia/Tokyo"),
    ("Turkey Standard Time", "Europe/Istanbul"),
    ("US Eastern Standard Time", "America/Indianapolis"),
    ("US Mountain Standard Time", "America/Phoenix"),
    ("W. Australia Standard Time", "Australia/Perth"),
    ("W. Europe Standard Time", "Europe/Berlin"),
];

const LONGEST_NAME: usize = 100;
const MOST_ZONES: usize = 100;

pub(crate) struct Zones<'a> {
    family: &'a TimeZone,
    /// Every one that the file defines, by its name. `None` if we don't understand how.
    here: BTreeMap<&'a str, Option<TimeZone>>,
}

impl<'a> Zones<'a> {
    pub fn new(family: &'a TimeZone, defined: &'a [Component]) -> Self {
        let zone = |one: &'a Component| {
            let name = find(&one.own, "TZID")?.value.trim();
            (name.len() <= LONGEST_NAME).then(|| (name, known(name).or_else(|| own(one))))
        };
        let here = defined.iter().take(MOST_ZONES).filter_map(zone).collect();
        Self { family, here }
    }

    /// `None` if nobody can say where that is.
    pub fn find(&self, name: Option<&str>) -> Option<TimeZone> {
        match name {
            None => Some(self.family.clone()),
            Some(name) => match self.here.get(name) {
                Some(zone) => zone.clone(),
                None => known(name),
            },
        }
    }
}

/// Some programs put a path in front: `/example.org/20070129_1/Europe/Paris`.
fn known(name: &str) -> Option<TimeZone> {
    if name.len() > LONGEST_NAME {
        return None;
    }
    if let Some((_, zone)) = WINDOWS.iter().find(|(windows, _)| *windows == name) {
        return TimeZone::get(zone).ok();
    }
    let ends = name.match_indices('/').map(|(at, _)| at + 1);
    std::iter::once(0)
        .chain(ends)
        .filter_map(|at| TimeZone::get(name.get(at..)?).ok())
        .find(|zone| !zone.is_unknown())
}

/// A zone as the file defines it: the newest standard time, and the newest summer time if it has one.
fn own(zone: &Component) -> Option<TimeZone> {
    let newest = |kind: &str| {
        let parts = zone.parts.iter().filter(|(name, _)| name == kind);
        let since = |part: &Vec<Property>| -> Option<DateTime> {
            find(part, "DTSTART")?.value.trim().parse().ok()
        };
        parts.map(|(_, part)| part).max_by_key(|part| since(part))
    };
    let (standard, summer) = (newest("STANDARD")?, newest("DAYLIGHT"));
    let offset = |part: &[Property]| offset(find(part, "TZOFFSETTO")?.value.trim());
    let usual = offset(standard)?;
    match summer {
        None => Some(TimeZone::fixed(Offset::from_seconds(usual).ok()?)),
        Some(summer) => {
            let (ahead, from, to) = (offset(summer)?, turn(summer)?, turn(standard)?);
            let (usual, ahead) = (posix(usual), posix(ahead));
            TimeZone::posix(&format!("<STD>{usual}<DST>{ahead},{from},{to}")).ok()
        }
    }
}

/// `-0500` or `+013000`, in seconds.
fn offset(text: &str) -> Option<i32> {
    let (sign, digits) = match text.split_at_checked(1)? {
        ("-", digits) => (-1, digits),
        ("+", digits) => (1, digits),
        _ => return None,
    };
    let two = |at: usize| digits.get(at..at + 2)?.parse::<i32>().ok();
    let seconds = if digits.len() == 6 { two(4)? } else { 0 };
    Some(sign * (two(0)? * 3600 + two(2)? * 60 + seconds))
}

/// POSIX counts to the west.
fn posix(offset: i32) -> String {
    let (sign, all) = (if offset > 0 { "-" } else { "+" }, offset.abs());
    format!(
        "{sign}{:02}:{:02}:{:02}",
        all / 3600,
        all / 60 % 60,
        all % 60
    )
}

/// When the clocks change each year, such as the second Sunday of March at 2 AM, as POSIX writes it.
fn turn(part: &[Property]) -> Option<String> {
    let at: DateTime = find(part, "DTSTART")?.value.trim().parse().ok()?;
    let rule = find(part, "RRULE")?.value.trim();
    let value = |name: &str| {
        let parts = rule.split(';').filter_map(|part| part.split_once('='));
        parts
            .filter(|(one, _)| *one == name)
            .map(|(_, value)| value)
            .next()
    };
    let known = ["FREQ", "INTERVAL", "BYDAY", "BYMONTH", "WKST"];
    let simple = rule
        .split(';')
        .all(|part| known.iter().any(|name| part.starts_with(name)));
    if !simple || value("FREQ")? != "YEARLY" || value("INTERVAL").unwrap_or("1") != "1" {
        return None;
    }
    let month: u8 = value("BYMONTH")?.parse().ok()?;
    let (week, day) = value("BYDAY")?.split_at_checked(value("BYDAY")?.len().checked_sub(2)?)?;
    let week = match week {
        "-1" => 5, // the last one
        "1" | "2" | "3" | "4" => week.parse().ok()?,
        _ => return None,
    };
    let day = ["SU", "MO", "TU", "WE", "TH", "FR", "SA"]
        .iter()
        .position(|one| *one == day)?;
    Some(format!(
        "M{month}.{week}.{day}/{:02}:{:02}:{:02}",
        at.hour(),
        at.minute(),
        at.second()
    ))
}
