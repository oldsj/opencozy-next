//! When a repeating event of a calendar file happens (RFC 5545, `RRULE`).
//!
//! A rule goes from period to period (days, weeks, months or years) and says which days of each are
//! meant. The time of day is always that of the first one, on the clock where it takes place, so a
//! lesson at 5 PM stays at 5 PM when the clocks change.
//!
//! Not here: what repeats within a day, or by the number of the week or of the day in the year. `Rule::read`
//! gives `None` for those.

use std::collections::BTreeSet;

use jiff::ToSpan;
use jiff::civil::{Date, DateTime, Weekday};
use jiff::tz::TimeZone;

use crate::Moment;
use crate::day::add_days;
use crate::ics::{Entry, When, day_of, moment};

/// The most days that one rule may look at: more than 250 years of them.
const WORK: u32 = 100_000;
const LONGEST_RULE: usize = 500;

#[derive(Clone, Copy, PartialEq, Eq)]
enum Every {
    Day,
    Week,
    Month,
    Year,
}

pub(crate) struct Rule {
    every: Every,
    /// Each one, each second one …
    interval: i64,
    count: Option<u32>,
    until: Option<Until>,
    months: Vec<i64>,
    /// Of the month. -1 is the last one.
    days: Vec<i64>,
    /// With a number it is the first, second or, with -1, last one of the month or year.
    weekdays: Vec<(Option<i64>, Weekday)>,
    /// Which of a period's days, after everything else.
    positions: Vec<i64>,
    week_starts: Weekday,
}

/// The last one may be then.
enum Until {
    Day(Date),
    At(Moment),
}

impl Rule {
    /// `first` is the first time, on the clock where it takes place.
    pub fn read(text: &str, first: DateTime, zone: &TimeZone) -> Option<Self> {
        if text.len() > LONGEST_RULE {
            return None;
        }
        let mut every = None;
        let mut rule = Self {
            every: Every::Day,
            interval: 1,
            count: None,
            until: None,
            months: Vec::new(),
            days: Vec::new(),
            weekdays: Vec::new(),
            positions: Vec::new(),
            week_starts: Weekday::Monday,
        };
        for part in text.trim().split(';').filter(|part| !part.is_empty()) {
            let (name, value) = part.split_once('=')?;
            let value = value.trim().to_ascii_uppercase();
            match name.trim().to_ascii_uppercase().as_str() {
                "FREQ" => {
                    every = Some(match value.as_str() {
                        "DAILY" => Every::Day,
                        "WEEKLY" => Every::Week,
                        "MONTHLY" => Every::Month,
                        "YEARLY" => Every::Year,
                        _ => return None,
                    });
                }
                "INTERVAL" => rule.interval = value.parse().ok().filter(|n| *n > 0)?,
                "COUNT" => rule.count = Some(value.parse().ok()?),
                "UNTIL" => rule.until = Some(until(&value, zone)?),
                "BYMONTH" => rule.months = numbers(&value)?,
                "BYMONTHDAY" => rule.days = numbers(&value)?,
                "BYSETPOS" => rule.positions = numbers(&value)?,
                "BYDAY" => rule.weekdays = value.split(',').map(weekday).collect::<Option<_>>()?,
                "WKST" => rule.week_starts = weekday(&value)?.1,
                // Some programs repeat here what the first time says already.
                "BYHOUR" if value == first.hour().to_string() => {}
                "BYMINUTE" if value == first.minute().to_string() => {}
                "BYSECOND" if value == first.second().to_string() => {}
                _ => return None,
            }
        }
        rule.every = every?;
        // What it doesn't say is as with the first time.
        if rule.days.is_empty() && rule.weekdays.is_empty() {
            match rule.every {
                Every::Day => {}
                Every::Week => rule.weekdays.push((None, first.weekday())),
                Every::Month => rule.days.push(first.day().into()),
                Every::Year => {
                    rule.days.push(first.day().into());
                    if rule.months.is_empty() {
                        rule.months.push(first.month().into());
                    }
                }
            }
        }
        Some(rule)
    }

    /// Whether it means this day, before `positions` choose among a period's.
    fn means(&self, day: Date) -> bool {
        let of_month = i64::from(day.day());
        let from_end = of_month - i64::from(day.days_in_month()) - 1;
        let has = |list: &[i64], n: i64| list.is_empty() || list.contains(&n);
        has(&self.months, day.month().into())
            && (has(&self.days, of_month) || self.days.contains(&from_end))
            && (self.weekdays.is_empty() || self.weekdays.iter().any(|one| self.is(*one, day)))
    }

    fn is(&self, (nth, weekday): (Option<i64>, Weekday), day: Date) -> bool {
        let (number, all) = match self.every {
            Every::Year if self.months.is_empty() => (day.day_of_year(), day.days_in_year()),
            _ => (day.day().into(), day.days_in_month().into()),
        };
        let from_start = i64::from((number - 1) / 7 + 1);
        let from_end = -i64::from((all - number) / 7 + 1);
        weekday == day.weekday() && nth.is_none_or(|nth| nth == from_start || nth == from_end)
    }

    /// The first day of the period that is `number` after the one with `day`, and of the next.
    fn period(&self, day: Date, number: i64) -> Option<(Date, Date)> {
        let (first, one) = match self.every {
            Every::Day => (day, 1.day()),
            Every::Week => {
                let into = day.weekday().since(self.week_starts);
                (day.checked_sub(i64::from(into).days()).ok()?, 1.week())
            }
            Every::Month => (day.first_of_month(), 1.month()),
            Every::Year => (day.first_of_year(), 1.year()),
        };
        let start = first.checked_add(one.checked_mul(number).ok()?).ok()?;
        Some((start, start.checked_add(one).ok()?))
    }

    /// How many periods lie between two days, or a few less.
    fn between(&self, first: Date, last: Date) -> i64 {
        let days = first.duration_until(last).as_hours() / 24;
        let longest = match self.every {
            Every::Day => 1,
            Every::Week => 7,
            Every::Month => 31,
            Every::Year => 366,
        };
        (days / longest - 1).max(0)
    }
}

fn numbers(text: &str) -> Option<Vec<i64>> {
    text.split(',').map(|n| n.trim().parse().ok()).collect()
}

/// `MO`, `2TU`, `-1FR`
fn weekday(text: &str) -> Option<(Option<i64>, Weekday)> {
    let text = text.trim();
    let (nth, day) = text.split_at_checked(text.len().checked_sub(2)?)?;
    let day = match day {
        "MO" => Weekday::Monday,
        "TU" => Weekday::Tuesday,
        "WE" => Weekday::Wednesday,
        "TH" => Weekday::Thursday,
        "FR" => Weekday::Friday,
        "SA" => Weekday::Saturday,
        "SU" => Weekday::Sunday,
        _ => return None,
    };
    let nth = if nth.is_empty() {
        None
    } else {
        Some(nth.parse().ok()?)
    };
    Some((nth, day))
}

fn until(text: &str, zone: &TimeZone) -> Option<Until> {
    if text.len() == 8 {
        return text.parse().ok().map(Until::Day);
    }
    let (text, zone) = match text.strip_suffix('Z') {
        Some(text) => (text, &TimeZone::UTC),
        None => (text, zone),
    };
    moment(text.parse().ok()?, zone).map(Until::At)
}

/// Every start from about `from` to about `to`, without the exceptions, and whether these are all: it
/// stops when the rule has looked at too many days. The first one always counts, also when the rule
/// doesn't mean its day.
pub(crate) fn starts(
    one: &Entry,
    from: Date,
    to: Date,
    all_work: &mut u32,
) -> (BTreeSet<When>, bool) {
    let mut all = one.also.clone();
    all.insert(one.start);
    let mut whole = true;
    if let Some(rule) = &one.rule {
        let most = WORK.min(*all_work);
        let mut work = most;
        whole = by_rule(one, rule, from, to, &mut work, &mut all).is_some();
        *all_work -= most - work;
    }
    all.retain(|start| {
        let day = day_of(*start, &one.zone);
        from <= day && day <= to && !one.except.contains(start)
    });
    (all, whole)
}

/// `None` when there is no work left.
fn by_rule(
    one: &Entry,
    rule: &Rule,
    from: Date,
    to: Date,
    work: &mut u32,
    all: &mut BTreeSet<When>,
) -> Option<()> {
    let first = one.local.date();
    let mut count = 1;
    // Whoever counts has to begin at the beginning.
    let mut number = match rule.count {
        Some(_) => 0,
        None => rule.between(first, from) / rule.interval * rule.interval,
    };
    while let Some((start, end)) = rule.period(first, number) {
        if start > to {
            break;
        }
        let days = std::iter::successors(Some(start), |day| Some(add_days(*day, 1)));
        let days: Vec<Date> = days.take_while(|day| *day < end).collect();
        *work = work.checked_sub(u32::try_from(days.len()).ok()?)?;
        let meant: Vec<Date> = days.into_iter().filter(|day| rule.means(*day)).collect();
        for (index, day) in meant.iter().enumerate() {
            let position = i64::try_from(index).ok()? + 1;
            let from_end = position - i64::try_from(meant.len()).ok()? - 1;
            let chosen = rule.positions.is_empty()
                || rule.positions.contains(&position)
                || rule.positions.contains(&from_end);
            if !chosen || *day <= first {
                continue;
            }
            let start = match one.start {
                When::Day(_) => When::Day(*day),
                When::At(_) => When::At(moment(day.to_datetime(one.local.time()), &one.zone)?),
            };
            let over = match (&rule.until, start) {
                (None, _) => false,
                (Some(Until::Day(last)), _) => day > last,
                (Some(Until::At(last)), When::At(at)) => at > *last,
                (Some(Until::At(last)), When::Day(_)) => {
                    *day > day_of(When::At(*last), &TimeZone::UTC)
                }
            };
            if over || rule.count.is_some_and(|most| count >= most) {
                return Some(());
            }
            count += 1;
            if *day >= from {
                all.insert(start);
            }
        }
        let Some(next) = number.checked_add(rule.interval) else {
            break;
        };
        number = next;
    }
    Some(())
}
