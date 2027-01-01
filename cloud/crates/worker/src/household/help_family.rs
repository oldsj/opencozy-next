//! What the AI service sees of the family, which is all in this file, and what it may suggest back. A parent's own Claude
//! (`claude_tools.rs`) gets the same parts from here, held back in the same way.
//!
//! It sees only the parts that it asked for, and of a child only the first name and a code that means nothing
//! elsewhere (`c1`). It never sees a calendar that the family keeps off the wall, a place, a note or a guest of an
//! event, which calendar one is from, time on a screen, a TV, an address, the family's name or an ID of ours. A new
//! field in here is one more thing that leaves this server, so it has to be on the page where parents say yes, too.
use super::{
    calendar,
    chores::{self, Kind, Task},
    credentials::Caller,
    meals, people, points, rewards, today,
    work::{Change, Look},
};
use crate::fault::{Fault, must, refuse};
use api::{
    requests::{ChoresChange, MealsChange},
    types::{HelpPart, HelpSuggestion, HelpSuggestionKind, MealSlot, NewChore, SetMeal},
};
use jiff::civil::Date;
use rules::{
    chores::{Occurrence, State},
    day::add_days,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value, json};
use uuid::Uuid;

/// The most days of the calendar, and the most weeks of meals.
const MOST_DAYS: i64 = 31;
const MOST_WEEKS: usize = 4;
/// How far from today it may look.
const BACK: i64 = 31;
const AHEAD: i64 = 92;
/// The calendar has no events from before yesterday, and its last days may still be missing (`calendar.rs`).
const CALENDAR_BACK: i64 = 1;
const CALENDAR_AHEAD: i64 = 90;
/// How far ahead it may suggest something, and how much of it.
const SUGGEST_AHEAD: i64 = 60;
const MOST_SUGGESTIONS: usize = 21;
/// What a suggested chore may pay in a family whose own pay less.
const FAIR_POINTS: i64 = 20;
pub const WEEKDAYS: [&str; 7] = [
    "sunday",
    "monday",
    "tuesday",
    "wednesday",
    "thursday",
    "friday",
    "saturday",
];

/// The parts it wants to see, within our limits.
pub struct Wants {
    pub parts: Vec<HelpPart>,
    day: Date,
    /// The first and the last day.
    calendar: (Date, Date),
    /// Mondays.
    weeks: Vec<Date>,
}

impl Wants {
    pub fn read(said: &Value, today: Date) -> Self {
        let near = |date: Date| date.clamp(add_days(today, -BACK), add_days(today, AHEAD));
        let date = |name: &str| said.get(name).and_then(date).map(near);
        let all = [
            HelpPart::Day,
            HelpPart::Calendar,
            HelpPart::Meals,
            HelpPart::Points,
        ];
        let named = list(said, "parts");
        let wanted = |part: &HelpPart| named.contains(&json!(part));
        let last = add_days(today, CALENDAR_AHEAD);
        let from = date("from")
            .unwrap_or(today)
            .clamp(add_days(today, -CALENDAR_BACK), last);
        let to = date("to").unwrap_or_else(|| add_days(from, 6)).min(last);
        let mut weeks: Vec<Date> = Vec::new();
        for day in list(said, "weeks").iter().filter_map(self::date) {
            let monday = monday_of(near(day));
            if weeks.len() < MOST_WEEKS && !weeks.contains(&monday) {
                weeks.push(monday);
            }
        }
        if weeks.is_empty() {
            weeks.push(monday_of(today));
        }
        weeks.sort_unstable();
        Self {
            parts: all.into_iter().filter(wanted).collect(),
            day: date("day").unwrap_or(today),
            calendar: (from, to.clamp(from, add_days(from, MOST_DAYS - 1))),
            weeks,
        }
    }

    /// One part with exactly these days, or why not. For whoever asks with a tool and can ask again.
    pub fn exactly(
        part: HelpPart,
        from: Option<Date>,
        to: Option<Date>,
        weeks: &[Date],
        today: Date,
    ) -> Result<Self, &'static str> {
        let (back, ahead, why) = match part {
            HelpPart::Calendar => (
                CALENDAR_BACK,
                CALENDAR_AHEAD,
                "The calendar can be looked at only from yesterday to 90 days ahead. What was on before that isn't kept.",
            ),
            _ => (
                BACK,
                AHEAD,
                "Only days from 31 days ago to 92 days ahead can be looked at.",
            ),
        };
        let last = add_days(today, ahead);
        let reach = add_days(today, -back)..=last;
        let mut days = from.iter().chain(&to).chain(weeks);
        if !days.all(|day| reach.contains(day)) {
            return Err(why);
        }
        let from = from.unwrap_or(today);
        let to = to.unwrap_or_else(|| add_days(from, 6).min(last));
        if to < from || to >= add_days(from, MOST_DAYS) {
            return Err(
                "`to` can't be before `from`, and at most 31 days can be looked at at once.",
            );
        }
        if weeks.len() > MOST_WEEKS {
            return Err("At most 4 weeks can be looked at at once.");
        }
        let weeks = json!({"parts": [part], "day": from, "from": from, "to": to, "weeks": weeks});
        Ok(Self::read(&weeks, today))
    }
}

fn list<'a>(said: &'a Value, name: &str) -> &'a [Value] {
    let list = said.get(name).and_then(Value::as_array);
    list.map(Vec::as_slice).unwrap_or_default()
}

fn date(said: &Value) -> Option<Date> {
    said.as_str()?.trim().parse().ok()
}

fn monday_of(date: Date) -> Date {
    add_days(date, -i64::from(date.weekday().to_monday_zero_offset()))
}

pub fn weekday(date: Date) -> String {
    date.strftime("%A").to_string()
}

/// What it gets to see.
pub struct Family {
    pub shown: Value,
    /// How many entries of a part didn't fit.
    pub left_out: Value,
    /// The child behind each code: `c1` is the first.
    pub children: Vec<Uuid>,
}

/// How much more can be sent, in bytes.
pub struct Room(pub usize);

impl Room {
    /// Those that still fit, from the start of the list, and how many don't.
    pub fn take(&mut self, all: Vec<Value>) -> (Vec<Value>, usize) {
        let count = all.len();
        let mut taken = Vec::new();
        for one in all {
            // It is sent as text inside of other JSON.
            let size = Value::from(one.to_string()).to_string().len();
            let Some(rest) = self.0.checked_sub(size) else {
                break;
            };
            self.0 = rest;
            taken.push(one);
        }
        let left_out = count - taken.len();
        (taken, left_out)
    }
}

/// As a parent sees it, so of every child. `room` is for all of it.
pub fn family(look: &Look, wants: &Wants, room: usize) -> Result<Family, Fault> {
    // What stands around the lists.
    let mut room = Room(room.saturating_sub(1_000));
    let mut shown = Map::new();
    let mut left_out = Map::new();
    let mut fit = |part: &str, all: Vec<Value>| {
        let (taken, rest) = room.take(all);
        if rest > 0 {
            left_out.insert(part.into(), rest.into());
        }
        taken
    };

    let mut there = people::children(look, None)?;
    there.retain(|child| !child.archived);
    let children: Vec<Uuid> = there.iter().map(|child| child.id).collect();
    let code = |id: Uuid| {
        let place = children.iter().position(|child| *child == id);
        place.map(|place| format!("c{}", place + 1))
    };
    if wants.parts.iter().any(|part| *part != HelpPart::Meals) {
        let names = there.iter().map(|child| {
            let first = child.name.split_whitespace().next();
            json!({"code": code(child.id), "name": first})
        });
        shown.insert("children".into(), fit("children", names.collect()).into());
    }
    for part in &wants.parts {
        match part {
            HelpPart::Day => {
                let mut all = Vec::new();
                for (child, one) in day(look, wants.day)? {
                    if let (Some(child), Value::Object(mut one)) = (code(child), one) {
                        one.insert("child".into(), child.into());
                        all.push(one.into());
                    }
                }
                let day = json!({
                    "date": wants.day, "weekday": weekday(wants.day), "list": fit("day", all),
                });
                shown.insert("day".into(), day);
            }
            HelpPart::Points => {
                let mut each = Vec::new();
                for child in &children {
                    let points = points::balance(look, *child)?;
                    each.push(json!({"child": code(*child), "points": points}));
                }
                let offered = rewards::rewards(look, None)?.into_iter();
                let offered = offered.filter(|reward| reward.available);
                let offered = offered.map(|one| json!({"title": one.title, "price": one.cost}));
                let points = json!({
                    "children": fit("points", each), "rewards": fit("rewards", offered.collect()),
                });
                shown.insert("points".into(), points);
            }
            HelpPart::Meals => {
                let mut all = Vec::new();
                for monday in &wants.weeks {
                    for day in (0..7).map(|n| add_days(*monday, n)) {
                        all.push(planned(look, day)?);
                    }
                }
                shown.insert("meals".into(), fit("meals", all).into());
            }
            HelpPart::Calendar => {
                let (from, to) = wants.calendar;
                let events = calendar::between_on_wall(look, (from, add_days(to, 1)))?;
                let mut all = Vec::new();
                for event in events {
                    let of = event.children.iter().filter_map(|child| code(*child));
                    let of: Vec<_> = of.collect();
                    all.push(match event.all_day {
                        true => {
                            let end: Date = must(event.end.parse().ok())?;
                            json!({
                                "title": event.title, "allDay": true, "from": event.start, "to": add_days(end, -1), "for": of,
                            })
                        }
                        false => json!({
                            "title": event.title, "allDay": false, "from": minute(&event.start), "to": minute(&event.end), "for": of,
                        }),
                    });
                }
                let calendar = json!({"from": from, "to": to, "events": fit("calendar", all)});
                shown.insert("calendar".into(), calendar);
            }
        }
    }
    Ok(Family {
        shown: shown.into(),
        left_out: left_out.into(),
        children,
    })
}

/// The family's own time of day, without the zone.
fn minute(time: &str) -> String {
    time.get(..16).unwrap_or_default().replace('T', " ")
}

/// Each chore and routine on the list of a day, and whose it is.
fn day(look: &Look, date: Date) -> Result<Vec<(Uuid, Value)>, Fault> {
    let today = look.now.today();
    let told = |(task, on_day): (Task, Occurrence)| {
        let kind = match task.kind {
            Kind::Chore => "chore",
            Kind::Routine => "routine",
        };
        let state = match on_day.state {
            State::Open if on_day.day < today => "missed",
            State::Open => "open",
            State::Waiting(_) => "waits for a parent",
            State::Done(_) => "done",
        };
        let one = json!({"kind": kind, "title": task.title, "state": state});
        (on_day.child, one)
    };
    Ok(today::list(look, date)?.into_iter().map(told).collect())
}

fn planned(look: &Look, date: Date) -> Result<Value, Fault> {
    let mut day = Map::new();
    day.insert("date".into(), json!(date));
    day.insert("weekday".into(), weekday(date).into());
    for slot in [MealSlot::Breakfast, MealSlot::Lunch, MealSlot::Dinner] {
        let name = must(json!(slot).as_str().map(str::to_owned))?;
        day.insert(name, Value::Null); // nothing yet
    }
    for meal in meals::meals(look, date)? {
        let name = must(json!(meal.slot).as_str().map(str::to_owned))?;
        let planned = match meal.note {
            Some(note) => json!({"title": meal.title, "note": note}),
            None => json!({"title": meal.title}),
        };
        day.insert(name, planned);
    }
    Ok(day.into())
}

/// The shape of its first answer: what it wants to see, or its words at once. Every service takes this part of
/// JSON Schema: no limits, and nothing may be left out.
pub fn wants_shape() -> Value {
    let text = json!({"type": ["string", "null"]});
    let part = json!({"type": "string", "enum": ["day", "calendar", "meals", "points"]});
    object(json!({
        "answer": text,
        "parts": {"type": "array", "items": part},
        "day": text,
        "from": text,
        "to": text,
        "weeks": {"type": "array", "items": {"type": "string"}},
    }))
}

/// And of its last one.
pub fn says_shape() -> Value {
    let text = json!({"type": ["string", "null"]});
    let slot = json!({"type": "string", "enum": ["breakfast", "lunch", "dinner"]});
    let weekday = json!({"type": "string", "enum": WEEKDAYS});
    let suggestion = object(json!({
        "kind": {"type": "string", "enum": ["meal", "chore"]},
        "title": {"type": "string"},
        "date": text,
        "slot": {"anyOf": [slot, {"type": "null"}]},
        "child": text,
        "points": {"type": ["integer", "null"]},
        "weekdays": {"anyOf": [{"type": "array", "items": weekday}, {"type": "null"}]},
    }));
    object(json!({
        "answer": {"type": "string"},
        "suggestions": {"type": "array", "items": suggestion},
    }))
}

fn object(fields: Value) -> Value {
    let names: Vec<&String> = fields.as_object().into_iter().flat_map(Map::keys).collect();
    json!({"type": "object", "additionalProperties": false, "required": names, "properties": fields})
}

/// Something that a parent can add with a tap, alone or with the rest of the list. It is within the contract's limits, and nothing else is ever added.
#[derive(Serialize, Deserialize)]
pub struct Suggestion {
    pub id: Uuid,
    pub added: bool,
    pub what: What,
}

#[derive(PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum What {
    Meal {
        date: Date,
        slot: MealSlot,
        title: String,
    },
    Chore(NewChore),
}

impl Suggestion {
    pub fn new(change: &Change, what: What) -> Result<Self, Fault> {
        Ok(Self {
            id: change.new_id()?,
            added: false,
            what,
        })
    }

    pub fn shown(self) -> HelpSuggestion {
        let shown = HelpSuggestion {
            added: self.added,
            child_id: None,
            date: None,
            days: None,
            id: self.id,
            kind: HelpSuggestionKind::Meal,
            points: None,
            slot: None,
            title: String::new(),
        };
        match self.what {
            What::Meal { date, slot, title } => HelpSuggestion {
                date: Some(date),
                slot: Some(slot),
                title,
                ..shown
            },
            What::Chore(chore) => HelpSuggestion {
                kind: HelpSuggestionKind::Chore,
                child_id: Some(chore.child_id),
                date: chore.date,
                days: chore.days,
                points: Some(chore.points),
                title: chore.title,
                ..shown
            },
        }
    }
}

/// Its suggestions that could be added right now. The others are left out without a word. `children` are those behind
/// its codes.
pub fn suggestions(
    change: &Change,
    said: &Value,
    children: &[Uuid],
) -> Result<Vec<Suggestion>, Fault> {
    let highest = highest_points(&chores::tasks(change, None)?);
    let mut all: Vec<Suggestion> = Vec::new();
    for one in list(said, "suggestions") {
        if all.len() >= MOST_SUGGESTIONS {
            break;
        }
        if let Ok(what) = checked(change, one, children, highest, &all)? {
            all.push(Suggestion::new(change, what)?);
        }
    }
    Ok(all)
}

/// The most that a new chore may pay.
pub fn highest_points(tasks: &[Task]) -> i64 {
    let pays = tasks.iter().map(|task| task.points);
    pays.fold(FAIR_POINTS, i64::max)
}

/// What one of them comes to, or why it can't be added. `before` are those in front of it.
pub fn checked(
    look: &Look,
    said: &Value,
    children: &[Uuid],
    highest: i64,
    before: &[Suggestion],
) -> Result<Result<What, &'static str>, Fault> {
    let today = look.now.today();
    let days = today..=add_days(today, SUGGEST_AHEAD);
    let date = said.get("date").and_then(date);
    if date.is_some_and(|date| !days.contains(&date)) {
        return Ok(Err("That day is over, or more than 60 days ahead."));
    }
    match said.get("kind").and_then(Value::as_str) {
        Some("meal") => meal(look, said, date, before),
        Some("chore") => chore(look, said, date, children, highest),
        _ => Ok(Err("It is neither a meal nor a chore.")),
    }
}

fn meal(
    look: &Look,
    said: &Value,
    date: Option<Date>,
    before: &[Suggestion],
) -> Result<Result<What, &'static str>, Fault> {
    let slot = said.get("slot").cloned().unwrap_or_default();
    let (Some(title), Some(date), Ok(slot)) = (title(said), date, serde_json::from_value(slot))
    else {
        return Ok(Err("A meal needs a title, a date and a slot."));
    };
    let same = |one: &Suggestion| matches!(one.what, What::Meal { date: d, slot: s, .. } if d == date && s == slot);
    if before.iter().any(same) {
        return Ok(Err("There is another one for that slot in here."));
    }
    if taken(look, date, slot)? {
        return Ok(Err("Something is planned there already."));
    }
    let within: Result<SetMeal, _> =
        serde_json::from_value(json!({"title": title, "expectedVersion": 0}));
    Ok(match within {
        Ok(_) => Ok(What::Meal { date, slot, title }),
        Err(_) => Err("The title is too long."),
    })
}

fn chore(
    look: &Look,
    said: &Value,
    date: Option<Date>,
    children: &[Uuid],
    highest: i64,
) -> Result<Result<What, &'static str>, Fault> {
    let code = said.get("child").and_then(Value::as_str);
    let child = code.and_then(|code| behind(code, children));
    let (Some(title), Some(child)) = (title(said), child) else {
        return Ok(Err("A chore needs a title and the code of one child."));
    };
    let named: Vec<&str> = list(said, "weekdays")
        .iter()
        .filter_map(Value::as_str)
        .collect();
    let mut days = Vec::new();
    for (number, name) in (0..).zip(WEEKDAYS) {
        if named.iter().any(|one| one.eq_ignore_ascii_case(name)) {
            days.push(number);
        }
    }
    // Guessing them could cost the family more than it wants to give.
    let Some(points) = said.get("points").and_then(Value::as_i64) else {
        return Ok(Err("A chore needs its points."));
    };
    let mut new = json!({"childId": child, "title": title, "points": points});
    match date {
        Some(date) if days.is_empty() => set(&mut new, "date", json!(date)),
        None if !days.is_empty() => set(&mut new, "days", json!(days)),
        _ => return Ok(Err("A chore has either a date or weekdays.")),
    }
    if points > highest {
        return Ok(Err("Those are more points than any chore here pays."));
    }
    if people::live_child(look, child).is_err() {
        return Ok(Err("That child isn't there any more."));
    }
    Ok(match serde_json::from_value(new) {
        Ok(new) => Ok(What::Chore(new)),
        Err(_) => Err("The title is too long, or the points are below zero."),
    })
}

/// The child behind a code such as `c1`.
pub fn behind(code: &str, children: &[Uuid]) -> Option<Uuid> {
    let place: usize = code.trim().strip_prefix('c')?.parse().ok()?;
    children.get(place.checked_sub(1)?).copied()
}

fn set(object: &mut Value, name: &str, value: Value) {
    if let Some(object) = object.as_object_mut() {
        object.insert(name.into(), value);
    }
}

fn title(said: &Value) -> Option<String> {
    let title = plain(said.get("title")?.as_str()?);
    let words: Vec<&str> = title.split_whitespace().collect();
    Some(words.join(" ")).filter(|title| !title.is_empty())
}

/// The flags of England, Scotland and Wales: a black one, and behind it letters that nobody sees.
const FLAGS: [&str; 3] = [
    "\u{1F3F4}\u{E0067}\u{E0062}\u{E0065}\u{E006E}\u{E0067}\u{E007F}",
    "\u{1F3F4}\u{E0067}\u{E0062}\u{E0073}\u{E0063}\u{E0074}\u{E007F}",
    "\u{1F3F4}\u{E0067}\u{E0062}\u{E0077}\u{E006C}\u{E0073}\u{E007F}",
];

/// Its words without anything that isn't one. Nothing invisible stays either, so no text looks empty, reads backward, or
/// says something to an AI that a person can't see. What joins letters or emoji stays, but only right behind something
/// that can be seen, and the letters behind a flag only when they are one of the three whole.
pub fn plain(text: &str) -> String {
    let mut plain = String::new();
    let text = text.replace("\r\n", "\n");
    let mut rest = text.as_str();
    while let Some(c) = rest.chars().next() {
        if let Some(flag) = FLAGS.iter().find(|flag| rest.starts_with(**flag)) {
            plain.push_str(flag);
            rest = rest.strip_prefix(flag).unwrap_or_default();
            continue;
        }
        rest = rest.strip_prefix(c).unwrap_or_default();
        let last = plain.chars().next_back();
        let stays = match c {
            '\n' | '\t' => true,
            // Joiners, for Persian and the scripts of India for example, and for a family in one emoji.
            '\u{180E}' | '\u{200C}' | '\u{200D}' => {
                last.is_some_and(|last| !last.is_whitespace() && (!invisible(last) || style(last)))
            }
            _ if style(c) => last.is_some_and(|last| !last.is_whitespace() && !invisible(last)),
            _ => !c.is_control() && !invisible(c),
        };
        if stays {
            plain.push(c);
        }
    }
    plain
}

/// Chooses between two looks of the character before it, such as an emoji in color.
const fn style(c: char) -> bool {
    matches!(c, '\u{180B}'..='\u{180D}' | '\u{180F}' | '\u{FE00}'..='\u{FE0F}' | '\u{E0100}'..='\u{E01EF}')
}

/// Unicode's `Default_Ignorable_Code_Point`, the marks around notes between lines, and the empty Braille pattern.
const fn invisible(c: char) -> bool {
    matches!(
        c,
        '\u{AD}'
            | '\u{34F}'
            | '\u{61C}'
            | '\u{115F}'..='\u{1160}'
            | '\u{17B4}'..='\u{17B5}'
            | '\u{180B}'..='\u{180F}'
            | '\u{200B}'..='\u{200F}'
            | '\u{202A}'..='\u{202E}'
            | '\u{2060}'..='\u{206F}'
            | '\u{2800}'
            | '\u{3164}'
            | '\u{FE00}'..='\u{FE0F}'
            | '\u{FEFF}'
            | '\u{FFA0}'
            | '\u{FFF0}'..='\u{FFFB}'
            | '\u{1BCA0}'..='\u{1BCA3}'
            | '\u{1D173}'..='\u{1D17A}'
            | '\u{E0000}'..='\u{E0FFF}'
    )
}

pub fn taken(look: &Look, date: Date, slot: MealSlot) -> Result<bool, Fault> {
    let there = meals::meals(look, date)?;
    Ok(there.iter().any(|meal| meal.slot == slot))
}

/// Does what was stored, as if the parent had typed it into the page for meals or for chores.
pub fn add(change: &Change, caller: &Caller, what: &What) -> Result<(), Fault> {
    match what {
        What::Meal { date, slot, title } => {
            if taken(change, *date, *slot)? {
                let words = "Something is planned there by now.";
                return refuse(409, "slot_taken", words);
            }
            let body = SetMeal {
                expected_version: 0,
                note: None,
                recipe_id: None,
                title: Some(title.clone()),
            };
            let (date, slot) = (*date, *slot);
            meals::change(change, caller, MealsChange::SetMeal { date, slot, body })?;
        }
        What::Chore(chore) => {
            let body = chore.clone();
            chores::change(change, caller, ChoresChange::CreateChore { body })?;
        }
    }
    Ok(())
}
