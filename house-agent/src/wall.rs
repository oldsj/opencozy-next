//! The wall knows only these four calls. Its source owns the day and the
//! meaning of a tick. The cache never turns an old answer into a new success.
use std::collections::HashMap;
use std::mem::{Discriminant, discriminant};

use hyper::StatusCode;
use hyper::body::Bytes;
use jiff::civil::{Date, Weekday};
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan};
use serde::Deserialize;
use serde_json::{Value, json};

use crate::http::{self, Answer, BAD, MISSING, Problem};

pub enum Call {
    Session,
    Today,
    Meals,
    Tick {
        chore: String,
        key: String,
        body: Bytes,
    },
}

trait Source: Send {
    fn ask(&mut self, call: Call, now: Timestamp) -> Result<Value, Problem>;
}

pub struct Wall {
    source: Box<dyn Source>,
    last: HashMap<Discriminant<Call>, (Timestamp, Bytes)>,
}

impl Wall {
    pub fn example() -> Option<Self> {
        let family: Family = serde_json::from_str(include_str!("../fixtures/family.json")).ok()?;
        let zone = TimeZone::get(family.household.get("timeZone")?.as_str()?).ok()?;
        let source = Example {
            family,
            zone,
            ticks: HashMap::new(),
        };
        Some(Self {
            source: Box::new(source),
            last: HashMap::new(),
        })
    }

    pub fn answer(&mut self, call: Call) -> Result<Answer, Problem> {
        let kind = discriminant(&call);
        let now = Timestamp::now();
        let answer = Bytes::from(self.source.ask(call, now)?.to_string());
        self.last.insert(kind, (now, answer.clone()));
        Ok(http::fixed("application/json", answer))
    }
}

#[derive(Deserialize)]
struct Family {
    household: Value,
    pages: Vec<Value>,
    children: Vec<Child>,
    dinners: [String; 7],
}

#[derive(Deserialize)]
struct Child {
    id: String,
    name: String,
    color: String,
    points: u32,
    chores: Vec<Chore>,
}

#[derive(Deserialize)]
struct Chore {
    id: String,
    title: String,
    points: u32,
}

impl Chore {
    fn item(&self, pending: bool) -> Value {
        let state = if pending { "pending" } else { "open" };
        json!({"id":self.id, "title":self.title, "points":self.points, "state":state})
    }
}

struct Example {
    family: Family,
    zone: TimeZone,
    ticks: HashMap<String, Tick>,
}

struct Tick {
    at: Timestamp,
    day: Date,
    chore: String,
    body: Bytes,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields, rename_all = "camelCase")]
struct ForDay {
    #[serde(default, deserialize_with = "present")]
    day: Option<String>,
    #[serde(default, deserialize_with = "present")]
    child_id: Option<String>,
}

// Both fields can be omitted. Neither may be null.
fn present<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<String>, D::Error> {
    String::deserialize(d).map(Some)
}

impl Example {
    fn pending(&self, id: &str, day: Date) -> bool {
        self.ticks
            .values()
            .any(|tick| tick.day == day && tick.chore == id)
    }

    fn today(&self, day: Date, now: Timestamp) -> Value {
        let children: Vec<_> = self.family.children.iter().map(|child| {
            let items: Vec<_> = child.chores.iter()
                .map(|c| c.item(self.pending(&c.id, day))).collect();
            let completed = items.iter().filter(|i| i.get("state").is_some_and(|s| s == "pending")).count();
            json!({
                "child":{"id":child.id, "name":child.name, "color":child.color, "points":child.points,
                         "earnedToday":0, "completed":completed, "total":items.len()},
                "groups":[{"id":child.id, "kind":"chores", "title":"Chores",
                           "done":false, "pending":false, "items":items}]
            })
        }).collect();
        json!({"householdDay":day.to_string(), "serverTime":now.to_string(), "children":children})
    }

    fn meals(&self, day: Date) -> Result<Value, Problem> {
        let offset = i64::from(day.weekday().since(Weekday::Monday));
        let monday = day.checked_sub(offset.days()).map_err(|_| BAD)?;
        let mut days = Vec::new();
        for (i, title) in self.family.dinners.iter().enumerate() {
            let date = monday.checked_add((i as i64).days()).map_err(|_| BAD)?;
            let id = format!("40000000-0000-4000-8000-{:012}", i + 1);
            days.push(json!({"date":date.to_string(), "meals":[
                {"id":id, "slot":"dinner", "title":title, "version":1}
            ]}));
        }
        Ok(json!({"weekStart":monday.to_string(), "days":days}))
    }

    fn tick(
        &mut self,
        now: Timestamp,
        today: Date,
        id: &str,
        key: &str,
        body: Bytes,
    ) -> Result<Value, Problem> {
        let (child, chore) = self
            .family
            .children
            .iter()
            .find_map(|child| child.chores.iter().find(|c| c.id == id).map(|c| (child, c)))
            .ok_or(MISSING)?;
        self.ticks
            .retain(|_, tick| now.as_second() - tick.at.as_second() < 7 * 86400);
        if let Some(tick) = self.ticks.get(key) {
            if tick.chore != id || tick.body != body {
                return Err(Problem(
                    StatusCode::UNPROCESSABLE_ENTITY,
                    "idempotency_key_reused",
                    "That was a different change.",
                ));
            }
            return Ok(chore.item(true));
        }
        let input: &[u8] = if body.is_empty() { b"{}" } else { &body };
        if !input.trim_ascii_start().starts_with(b"{") {
            return Err(BAD);
        }
        let request: ForDay = serde_json::from_slice(input).map_err(|_| BAD)?;
        if request.child_id.is_some_and(|c| c != child.id) {
            return Err(Problem(
                StatusCode::CONFLICT,
                "not_on_list",
                "That isn't on this child's list.",
            ));
        }
        let day = match request.day {
            Some(s) => s
                .parse::<Date>()
                .ok()
                .filter(|date| date.to_string() == s)
                .ok_or(BAD)?,
            None => today,
        };
        if day > today {
            return Err(Problem(
                StatusCode::CONFLICT,
                "not_yet",
                "That day hasn't started.",
            ));
        }
        if day < today.checked_sub(2.days()).map_err(|_| BAD)? {
            return Err(Problem(
                StatusCode::CONFLICT,
                "too_late",
                "That day was too long ago.",
            ));
        }
        if self.pending(id, day) {
            return Err(Problem(
                StatusCode::CONFLICT,
                "already_done",
                "That is already done.",
            ));
        }
        self.ticks.insert(
            key.to_owned(),
            Tick {
                at: now,
                day,
                chore: id.to_owned(),
                body,
            },
        );
        Ok(chore.item(true))
    }
}

impl Source for Example {
    fn ask(&mut self, call: Call, now: Timestamp) -> Result<Value, Problem> {
        let today = self.zone.to_datetime(now).date();
        match call {
            Call::Session => Ok(json!({
                "household":self.family.household, "scopes":["today","meals","home"],
                "pages":self.family.pages
            })),
            Call::Today => Ok(self.today(today, now)),
            Call::Meals => self.meals(today),
            Call::Tick { chore, key, body } => self.tick(now, today, &chore, &key, body),
        }
    }
}
