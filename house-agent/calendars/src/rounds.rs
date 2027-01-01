//! Every 15 minutes: reads each calendar and sends what is on. Whatever goes wrong with one of them, nothing is
//! sent for it, so the server keeps what it had and says how old that is. An empty list would say "nothing on".
use std::collections::BTreeMap;
use std::time::{Duration, Instant};

use jiff::civil::Date;
use jiff::tz::TimeZone;
use jiff::{SignedDuration, Timestamp};
use rules::Moment;
use rules::day::{add_days, date_of, start_of};
use rules::ics::{self, Span};
use serde::Serialize;
use ureq::http::{HeaderValue, Request, header};
use uuid::Uuid;

use crate::apple::Apple;
use crate::settings::Settings;
use crate::web::{Address, Trouble, Web};

const EVERY: Duration = Duration::from_secs(15 * 60);
/// The same as before is sent again after this. The server counts three hours without news as out of date, and
/// each request counts for its free plan.
const AGAIN: Duration = Duration::from_secs(60 * 60);
/// After it didn't work. That doubles each time, up to an hour.
const PAUSE: Duration = Duration::from_secs(5 * 60);
const LONGEST_PAUSE: Duration = Duration::from_secs(60 * 60);
/// From yesterday. It is the most the server takes at once.
const DAYS: i64 = 42;
/// As the server's contract has it.
const MOST_TIMED: usize = 300;
const MOST_ALL_DAY: usize = 100;
const LARGEST: usize = 256 * 1024;
/// Strangers can send an invitation, and with it a rule that takes long to follow.
const LONGEST_READ: Duration = Duration::from_secs(30);

struct Followed {
    address: Address,
    key: String,
    next: Instant,
    fails: u32,
    /// What the server took last, and when.
    sent: Option<(String, Instant)>,
}

pub struct Rounds {
    apple: Apple,
    server: Server,
    zone: TimeZone,
    followed: Vec<Followed>,
    refused: bool,
    /// Hears counts and what went wrong, and a calendar's number in the settings. Never a name or a title.
    say: Box<dyn FnMut(String)>,
}

impl Rounds {
    pub fn new(
        settings: &Settings,
        apple: Apple,
        now: Instant,
        say: Box<dyn FnMut(String)>,
    ) -> Result<Self, &'static str> {
        let all = settings.calendars.iter().map(|pair| {
            let address = Address::read(&pair.calendar).filter(|address| apple.allows(address))?;
            Some(Followed {
                address,
                key: pair.key.clone(),
                next: now,
                fails: 0,
                sent: None,
            })
        });
        let followed: Option<Vec<_>> = all.collect();
        let followed = followed
            .filter(|all| !all.is_empty())
            .ok_or("Choose the calendars first, with the lines that `calendars find` prints.")?;
        Ok(Self {
            apple,
            server: Server {
                web: Web::new(),
                address: settings.server.clone(),
                sign_in: settings.server()?,
            },
            zone: settings.zone.clone(),
            followed,
            refused: false,
            say,
        })
    }

    /// Reads those whose time has come.
    pub fn round(&mut self, now: Timestamp, clock: Instant) {
        for (number, one) in (1..).zip(&mut self.followed) {
            if self.refused || one.next > clock {
                continue;
            }
            let result = body(&self.apple, one, &self.zone, now).and_then(|(body, count)| {
                let same = |(sent, at): &(String, Instant)| *sent == body && clock - *at < AGAIN;
                if one.sent.as_ref().is_some_and(same) {
                    return Ok(None);
                }
                self.server.send(&body)?;
                one.sent = Some((body, clock));
                Ok(Some(count))
            });
            match result {
                Ok(sent) => {
                    if let Some(count) = sent {
                        (self.say)(format!("calendar {number}: sent {count} events"));
                    } else if one.fails > 0 {
                        (self.say)(format!("calendar {number}: works again, nothing new"));
                    }
                    one.fails = 0;
                    one.next = clock + EVERY;
                }
                Err(Trouble::Refused) => {
                    self.refused = true;
                    (self.say)(format!(
                        "{}. No more tries until somebody starts this program again, because too many can lock the account.",
                        Trouble::Refused
                    ));
                }
                Err(trouble) => {
                    let pause = PAUSE * 2_u32.pow(one.fails.min(4));
                    let pause = pause.min(LONGEST_PAUSE);
                    one.fails = one.fails.saturating_add(1);
                    one.next = clock + pause;
                    (self.say)(format!(
                        "calendar {number}: {trouble}. Nothing sent, next try in {} minutes",
                        pause.as_secs() / 60
                    ));
                }
            }
        }
    }

    /// Until the next one is due. `None` is never: Apple refused the password.
    pub fn wait(&self, clock: Instant) -> Option<Duration> {
        let next = self.followed.iter().map(|one| one.next).min();
        next.filter(|_| !self.refused)
            .map(|next| next.saturating_duration_since(clock))
    }
}

struct Server {
    web: Web,
    address: Address,
    sign_in: HeaderValue,
}

impl Server {
    fn send(&self, body: &str) -> Result<(), Trouble> {
        let request = Request::post(format!("{}/api/house/calendar", self.address.origin))
            .header(header::AUTHORIZATION, self.sign_in.clone())
            .header(header::CONTENT_TYPE, "application/json")
            .header("Idempotency-Key", Uuid::new_v4().to_string())
            .body(body)
            .map_err(|_| Trouble::NotUnderstood)?;
        match self.web.ask(request)?.status().as_u16() {
            204 => Ok(()),
            status => Err(Trouble::Server(status)),
        }
    }
}

/// `HouseEvents` in `api/src/calendar.yaml`. Nothing else ever leaves the house.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Body<'a> {
    calendar: &'a str,
    from: String,
    to: String,
    timed: Vec<Sent>,
    all_day: Vec<Sent>,
}

#[derive(Serialize)]
struct Sent {
    uid: String,
    /// Without one somebody is just busy.
    #[serde(skip_serializing_if = "Option::is_none")]
    title: Option<String>,
    start: String,
    end: String,
}

/// What to send for one calendar, and how many events that is.
fn body(
    apple: &Apple,
    one: &Followed,
    zone: &TimeZone,
    now: Timestamp,
) -> Result<(String, usize), Trouble> {
    let from = add_days(date_of(Moment(now.as_second()), zone), -1);
    let to = add_days(from, DAYS);
    // A day more on each side: Apple doesn't know where a time without a zone is meant.
    let utc = |day: Date| {
        Ok(at(start_of(day, zone))?
            .strftime("%Y%m%dT%H%M%SZ")
            .to_string())
    };
    let (first, last) = (utc(add_days(from, -1))?, utc(add_days(to, 1))?);
    let files = apple.files(&one.address, &first, &last)?;

    // By ID and start, because the server takes each pair once. In order, so the same events are the same text.
    let (mut timed, mut all_day) = (BTreeMap::new(), BTreeMap::new());
    let began = Instant::now();
    for file in &files {
        let read = ics::read(file.as_bytes(), zone, from, to).ok_or(Trouble::NotUnderstood)?;
        if read.too_much || began.elapsed() > LONGEST_READ {
            return Err(Trouble::TooMuch);
        }
        for event in read.events {
            // An ID can hold somebody's address, so the server gets one made from it.
            let uid = Uuid::new_v5(&Uuid::NAMESPACE_OID, event.uid.as_bytes()).to_string();
            let (list, start, end) = match event.span {
                Span::Days(start, end) => (&mut all_day, start.to_string(), end.to_string()),
                Span::Time(start, end) => {
                    (&mut timed, at(start)?.to_string(), at(end)?.to_string())
                }
            };
            list.entry((uid.clone(), start.clone())).or_insert(Sent {
                uid,
                title: event.title,
                start,
                end,
            });
        }
    }
    let count = timed.len() + all_day.len();
    if timed.len() > MOST_TIMED || all_day.len() > MOST_ALL_DAY {
        return Err(Trouble::TooMuch);
    }
    let body = serde_json::to_string(&Body {
        calendar: &one.key,
        from: from.to_string(),
        to: to.to_string(),
        timed: timed.into_values().collect(),
        all_day: all_day.into_values().collect(),
    })
    .map_err(|_| Trouble::NotUnderstood)?;
    if body.len() > LARGEST {
        return Err(Trouble::TooMuch);
    }
    Ok((body, count))
}

fn at(moment: Moment) -> Result<Timestamp, Trouble> {
    Timestamp::UNIX_EPOCH
        .checked_add(SignedDuration::from_secs(moment.0))
        .map_err(|_| Trouble::NotUnderstood)
}
