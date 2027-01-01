//! The tools of a parent's own Claude: their names, what each takes, and what those that look something up answer.
//!
//! The day, the calendar, the meals and the points come from the code behind AI help (`help_family.rs`), so the same things
//! are held back here. Added is only the children's screen time. **Whatever a tool here answers leaves this server**, so
//! something new has to be on the page where parents say yes, too, and raises `TERMS` in `claude.rs`. Never in an answer: a
//! parent's name or address, a key, the name of a device, a TV or a room, the network, and who is at home.
use super::{
    bank,
    credentials::Caller,
    help_family::{self as family, Wants},
    people, screen_time, tvs,
    work::Look,
};
use crate::fault::Fault;
use api::types::{HelpPart, MealSlot};
use jiff::{Timestamp, civil::Date};
use rules::{Moment, day::HoursNow};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::{Map, Value, json};

/// The most of the family that goes into one answer, in bytes. What doesn't fit is counted in `leftOut`.
pub const MOST_BYTES: usize = 48_000;
/// The most entries of one proposal, as the contract has it.
pub const MOST_ENTRIES: usize = 21;

/// What one message asks of a household. All that can come from Claude is one of these, and none of them is a change.
#[derive(Serialize, Deserialize)]
pub enum Wish {
    /// Nothing of the family. It counts for the limits all the same.
    Nothing,
    Look(Ask),
    /// What `help_family::checked` reads.
    Propose(Vec<Value>),
    /// What became of the proposals.
    Proposals,
}

#[derive(Serialize, Deserialize)]
pub enum Ask {
    Day(Option<Date>),
    Calendar(Option<Date>, Option<Date>),
    Meals(Vec<Date>),
    Points,
    Time,
}

struct Tool {
    name: &'static str,
    title: &'static str,
    about: &'static str,
    takes: fn() -> Value,
    only_looks: bool,
}

const TOOLS: [Tool; 8] = [
    Tool {
        name: "day",
        title: "A day's chores",
        about: "Each child's chores and routines on one day, and what is done. Without `date` it is today. `children` has each child's code, such as c1, and first name.",
        takes: || object(&[], json!({"date": day("The day to look at")})),
        only_looks: true,
    },
    Tool {
        name: "calendar",
        title: "The calendar",
        about: "What is on: titles, times and which children it is for. From today for a week, or the days in `from` and `to`, at most 31 at once, from yesterday to 90 days ahead: what was on before that isn't kept. Only calendars that the family shows on its wall are in here: when nothing is on, say that too.",
        takes: || {
            object(
                &[],
                json!({"from": day("The first day"), "to": day("The last day")}),
            )
        },
        only_looks: true,
    },
    Tool {
        name: "meals",
        title: "Planned meals",
        about: "Breakfast, lunch and dinner for whole weeks, Monday to Sunday. null means that nothing is planned.",
        takes: || {
            let weeks = json!({
                "type": "array", "maxItems": 4, "items": day("Any day of a week"),
                "description": "The weeks to look at. Without them it is this one.",
            });
            object(&[], json!({"weeks": weeks}))
        },
        only_looks: true,
    },
    Tool {
        name: "points",
        title: "Points and rewards",
        about: "How many points each child has, and what the rewards cost.",
        takes: || object(&[], json!({})),
        only_looks: true,
    },
    Tool {
        name: "time",
        title: "Screen time",
        about: "Each child's saved minutes for the iPad and for TV, what is running now and until when, and the hours in which a child may start time by themselves. `allowedHours` null means at any time. For the iPad, `savedMinutes` leaves out time that was started: that runs until `openUntil` and comes on top. For TV, `savedMinutes` still has the time that is running in it, and goes down while the child watches.",
        takes: || object(&[], json!({})),
        only_looks: true,
    },
    Tool {
        name: "proposals",
        title: "What became of proposals",
        about: "The proposals that are still listed, and for each entry whether it waits for a parent, was added or was put away. A proposal leaves the list after seven days, or sooner when the last of its days is over, also when all of it was added. So when one isn't in here, don't say what became of it: look at `meals` or `day`.",
        takes: || object(&[], json!({})),
        only_looks: true,
    },
    Tool {
        name: "propose_meals",
        title: "Propose meals",
        about: "Proposes meals for empty slots of the meal plan. It changes nothing: a parent has to add each one in the app. Look at `meals` first. Only when the person asked for it.",
        takes: || {
            let meal = object(
                &["date", "slot", "title"],
                json!({
                    "date": day("From today to 60 days ahead"),
                    "slot": {"type": "string", "enum": ["breakfast", "lunch", "dinner"]},
                    "title": {"type": "string", "description": "Short: the dish", "minLength": 1, "maxLength": 80},
                }),
            );
            object(&["meals"], json!({"meals": entries(&meal)}))
        },
        only_looks: false,
    },
    Tool {
        name: "propose_chores",
        title: "Propose chores",
        about: "Proposes chores for the children. It changes nothing: a parent has to add each one in the app. Look at `day` first. Each has either a `date` or `weekdays`. Only when the person asked for it.",
        takes: || {
            let weekday = json!({
                "type": "string",
                "enum": ["monday", "tuesday", "wednesday", "thursday", "friday", "saturday", "sunday"],
            });
            let chore = object(
                &["child", "name", "title", "points"],
                json!({
                    "child": {"type": "string", "description": "The child's code, such as c1"},
                    "name": {"type": "string", "description": "The same child's first name, as `day` has it"},
                    "title": {"type": "string", "description": "Short: what to do", "minLength": 1, "maxLength": 80},
                    "points": {"type": "integer", "description": "A small number such as 3, unless the person names one", "minimum": 0, "maximum": 1000},
                    "date": day("For a chore that is done once. From today to 60 days ahead"),
                    "weekdays": {"type": "array", "description": "For a chore that comes back each week", "items": weekday, "minItems": 1, "maxItems": 7, "uniqueItems": true},
                }),
            );
            object(&["chores"], json!({"chores": entries(&chore)}))
        },
        only_looks: false,
    },
];

fn object(required: &[&str], properties: Value) -> Value {
    json!({"type": "object", "additionalProperties": false, "required": required, "properties": properties})
}

fn day(about: &str) -> Value {
    json!({"type": "string", "format": "date", "description": format!("{about}, such as 2026-12-31")})
}

fn entries(of: &Value) -> Value {
    json!({"type": "array", "minItems": 1, "maxItems": MOST_ENTRIES, "items": of})
}

/// All of them, as the protocol lists them. They are the same for everybody.
pub fn described() -> Vec<Value> {
    let described = |tool: &Tool| {
        json!({
            "name": tool.name, "title": tool.title, "description": tool.about, "inputSchema": (tool.takes)(),
            "annotations": {
                "title": tool.title, "readOnlyHint": tool.only_looks, "destructiveHint": false, "openWorldHint": false,
            },
        })
    };
    TOOLS.iter().map(described).collect()
}

/// Our own word for it, for the log.
pub fn named(tool: &str) -> Option<&'static str> {
    TOOLS.iter().map(|one| one.name).find(|name| *name == tool)
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Nothing {}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct OneDay {
    date: Option<Date>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Span {
    from: Option<Date>,
    to: Option<Date>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Weeks {
    weeks: Option<Vec<Date>>,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Meals {
    meals: Vec<Meal>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Meal {
    date: Date,
    slot: MealSlot,
    title: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Chores {
    chores: Vec<Chore>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Chore {
    child: String,
    name: String,
    title: String,
    points: i64,
    date: Option<Date>,
    weekdays: Option<Vec<Weekday>>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum Weekday {
    Monday,
    Tuesday,
    Wednesday,
    Thursday,
    Friday,
    Saturday,
    Sunday,
}

/// What a tool was sent, as one of our own types: nothing else goes on to a household. Or why not, for Claude.
pub fn read(tool: &str, sent: &Value) -> Result<Wish, &'static str> {
    Ok(match tool {
        "day" => {
            let OneDay { date } = typed(sent, "It takes `date`, a day such as 2026-12-31.")?;
            Wish::Look(Ask::Day(date))
        }
        "calendar" => {
            let why = "It takes `from` and `to`, days such as 2026-12-31.";
            let Span { from, to } = typed(sent, why)?;
            Wish::Look(Ask::Calendar(from, to))
        }
        "meals" => {
            let why = "It takes `weeks`, a list of days such as 2026-12-31.";
            let Weeks { weeks } = typed(sent, why)?;
            Wish::Look(Ask::Meals(weeks.unwrap_or_default()))
        }
        "points" => nothing(sent, Wish::Look(Ask::Points))?,
        "time" => nothing(sent, Wish::Look(Ask::Time))?,
        "proposals" => nothing(sent, Wish::Proposals)?,
        "propose_meals" => {
            let why = "It takes `meals`, a list. Each has a `date` such as 2026-12-31, a `slot` (breakfast, lunch or dinner) and a `title`, and nothing else.";
            let Meals { meals } = typed(sent, why)?;
            proposed("meal", &meals)?
        }
        "propose_chores" => {
            let why = "It takes `chores`, a list. Each has a `child` (a code such as c1), that child's `name`, a `title`, `points`, either a `date` such as 2026-12-31 or `weekdays` such as [\"monday\"], and nothing else.";
            let Chores { chores } = typed(sent, why)?;
            proposed("chore", &chores)?
        }
        _ => return Err("There is no such tool."),
    })
}

fn typed<T: DeserializeOwned>(sent: &Value, why: &'static str) -> Result<T, &'static str> {
    T::deserialize(sent).map_err(|_| why)
}

fn nothing(sent: &Value, wish: Wish) -> Result<Wish, &'static str> {
    typed::<Nothing>(sent, "It takes nothing.").map(|_| wish)
}

fn proposed(kind: &str, entries: &[impl Serialize]) -> Result<Wish, &'static str> {
    if entries.is_empty() || entries.len() > MOST_ENTRIES {
        return Err("A proposal has 1 to 21 entries.");
    }
    let one = |entry| {
        let mut entry = serde_json::to_value(entry).unwrap_or_default();
        if let Some(entry) = entry.as_object_mut() {
            entry.insert("kind".into(), kind.into());
        }
        entry
    };
    Ok(Wish::Propose(entries.iter().map(one).collect()))
}

/// What a tool answers that only looks, or why it can't.
pub fn told(look: &Look, caller: &Caller, ask: &Ask) -> Result<Result<Value, &'static str>, Fault> {
    let today = look.now.today();
    let wants = match ask {
        Ask::Day(date) => Wants::exactly(HelpPart::Day, *date, None, &[], today),
        Ask::Calendar(from, to) => Wants::exactly(HelpPart::Calendar, *from, *to, &[], today),
        Ask::Meals(weeks) => Wants::exactly(HelpPart::Meals, None, None, weeks, today),
        Ask::Points => Wants::exactly(HelpPart::Points, None, None, &[], today),
        Ask::Time => return Ok(Ok(dated(look, time(look)?))),
    };
    let wants = match wants {
        Ok(wants) => wants,
        Err(why) => return Ok(Err(why)),
    };
    let seen = family::family(look, caller, &wants, MOST_BYTES)?;
    let mut told = seen.shown;
    if let (Some(told), Some(left)) = (told.as_object_mut(), seen.left_out.as_object())
        && !left.is_empty()
    {
        told.insert("leftOut".into(), seen.left_out);
    }
    Ok(Ok(dated(look, told)))
}

/// With the family's own day around it: Claude may run where it is another one.
fn dated(look: &Look, mut told: Value) -> Value {
    let today = look.now.today();
    if let Some(told) = told.as_object_mut() {
        told.insert("today".into(), json!(today));
        told.insert("weekday".into(), family::weekday(today).into());
    }
    seen(told)
}

/// Without anything that a person wouldn't see. An invitation can have a title with more in it than its reader knows.
pub fn seen(told: Value) -> Value {
    match told {
        Value::String(text) => family::plain(&text).into(),
        Value::Array(all) => all.into_iter().map(seen).collect(),
        Value::Object(all) => all
            .into_iter()
            .map(|(name, one)| (name, seen(one)))
            .collect::<Map<_, _>>()
            .into(),
        told => told,
    }
}

/// Each child's screen time. Which TV or iPad it is stays here.
fn time(look: &Look) -> Result<Value, Fault> {
    let clock = |at: Moment| {
        let at = Timestamp::from_second(at.0).ok()?;
        let at = look.now.zone.to_datetime(at);
        Some(at.strftime("%F %H:%M").to_string())
    };
    let mut there = people::children(look, None)?;
    there.retain(|child| !child.archived);
    let mut all = Vec::new();
    for (number, child) in (1..).zip(&there) {
        let ipad = screen_time::load(look, child.id, None)?;
        let tv = tvs::of_child(look, child.id)?;
        let running = tv.watching.map(|on| Moment(on.ends_at.as_second()));
        let hours = bank::allowed_hours(look, child.id)?.zip(ipad.hours);
        let hours = hours.map(|(hours, rule)| {
            let now = match rule.status(look.now) {
                HoursNow::Open { closes } => json!({"open": true, "until": clock(closes)}),
                HoursNow::Closed { opens } => json!({"open": false, "until": clock(opens)}),
            };
            json!({"now": now, "schoolNight": hours.school_night, "weekend": hours.weekend})
        });
        all.push(json!({
            "code": format!("c{number}"),
            "name": child.name.split_whitespace().next(),
            "ipad": {
                "savedMinutes": ipad.bank.left() / 60,
                "openUntil": ipad.unlocked_until(look.now).and_then(clock),
            },
            "tv": {
                "savedMinutes": tv.seconds_remaining.max(0) / 60,
                "watchingUntil": running.and_then(clock),
            },
            "allowedHours": hours,
        }));
    }
    Ok(json!({"now": clock(look.now.at), "children": all}))
}
