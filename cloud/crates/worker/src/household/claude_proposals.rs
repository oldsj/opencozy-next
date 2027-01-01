//! What a parent's own Claude proposed, until a parent adds it or puts it away.
//!
//! **A proposal is no change.** It is a row of its own, what it proposes stays as it was made, and all that it can become is a
//! meal or a chore, entry by entry, by a parent's tap in the app. That is then the app's own change, with all its rules,
//! under that parent (`help_family::add`).
//!
//! Whether an entry still fits is looked at when it is proposed, each time that the list is read, and once more in the
//! same step as a parent's yes: the slot is empty, the child is there, the day isn't over, and no such chore is there yet.
//!
//! What a proposal says is sealed. One that a later version of this code can't read is skipped, and runs out like the
//! others.
use super::{
    chores::{self, Task},
    claude_tools::{MOST_BYTES, seen},
    credentials::Caller,
    help_family::{self as family, Room, Suggestion, What},
    jobs,
    live::Topic,
    people,
    work::{Change, Look, timestamp},
};
use crate::{
    answer::{Answer, nothing},
    fault::{Fault, not_found, refuse},
};
use api::types::{
    Child, ClaudeEntry, ClaudeEntryKind, ClaudeEntryProblem as Problem, ClaudeProposal,
    HelpSuggestionKind, NewChore,
};
use jiff::civil::Date;
use rules::{
    Moment,
    day::{self, Days, Weekdays},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

/// At most so many wait at a time.
const MOST_WAITING: usize = 5;
const KEEP_S: i64 = 7 * 24 * 60 * 60;
/// What is sealed under which name.
const PROPOSAL: &str = "claude_proposal";

pub const TABLE: &str = "
    -- What waits for a parent, and for seven days what became of it. Whose Claude it was is `adult`.
    CREATE TABLE claude_proposal (
        id TEXT PRIMARY KEY,
        adult TEXT NOT NULL REFERENCES adult (id),
        at INTEGER NOT NULL,
        until INTEGER NOT NULL,
        state TEXT NOT NULL CHECK (state IN ('waiting', 'added', 'away')),
        entries TEXT NOT NULL -- sealed
    ) STRICT;
";

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
enum State {
    Waiting,
    /// All of it.
    Added,
    /// By a parent.
    Away,
}

struct Proposal {
    id: Uuid,
    adult: Uuid,
    name: String,
    at: i64,
    until: i64,
    state: State,
    entries: Vec<Suggestion>,
}

/// Those whose time isn't up, the oldest first.
fn all(change: &Change, only: Option<Uuid>) -> Result<Vec<Proposal>, Fault> {
    #[derive(Deserialize)]
    struct Row {
        id: Uuid,
        adult: Uuid,
        name: String,
        at: i64,
        until: i64,
        state: State,
        entries: String,
    }
    let rows: Vec<Row> = change.rows(
        "SELECT json_object('id', proposal.id, 'adult', adult, 'name', adult.name, 'at', at, 'until', until,
             'state', state, 'entries', entries) AS json
         FROM claude_proposal AS proposal JOIN adult ON adult.id = proposal.adult
         WHERE until > ?1->>'now' AND (?1->>'only' IS NULL OR proposal.id = ?1->>'only') ORDER BY at, proposal.rowid",
        json!({"now": change.now.at.0, "only": only}),
    )?;
    if rows.is_empty() {
        return Ok(Vec::new());
    }
    let seal = change.seal(PROPOSAL)?;
    let read = |row: Row| {
        let entries = seal.open_text(&row.id.to_string(), &row.entries).ok()?;
        Some(Proposal {
            entries: serde_json::from_str(&entries).ok()?,
            id: row.id,
            adult: row.adult,
            name: row.name,
            at: row.at,
            until: row.until,
            state: row.state,
        })
    };
    Ok(rows.into_iter().filter_map(read).collect())
}

fn waiting(change: &Change, only: Option<Uuid>) -> Result<Vec<Proposal>, Fault> {
    let mut all = all(change, only)?;
    all.retain(|one| one.state == State::Waiting);
    Ok(all)
}

/// What entries are held against: read once for all of them.
struct There {
    tasks: Vec<Task>,
    children: Vec<Child>,
}

impl There {
    fn load(look: &Look) -> Result<Self, Fault> {
        let mut children = people::children(look, None)?;
        children.retain(|child| !child.archived);
        let tasks = chores::tasks(look, None)?;
        Ok(Self { tasks, children })
    }

    /// Why it can't be added as things are now.
    fn problem(&self, look: &Look, what: &What) -> Result<Option<Problem>, Fault> {
        let over = |date: Date| date < look.now.today();
        Ok(match what {
            What::Meal { date, .. } if over(*date) => Some(Problem::DayOver),
            What::Meal { date, slot, .. } => {
                family::taken(look, *date, *slot)?.then_some(Problem::SlotTaken)
            }
            What::Chore(chore) if chore.date.is_some_and(over) => Some(Problem::DayOver),
            What::Chore(chore) if !self.children.iter().any(|one| one.id == chore.child_id) => {
                Some(Problem::ChildGone)
            }
            What::Chore(chore) => {
                let same = |task: &Task| {
                    task.child == chore.child_id
                        && same_words(&task.title, &chore.title)
                        && meet(days(chore), task.rule().days)
                };
                self.tasks.iter().any(same).then_some(Problem::AlreadyThere)
            }
        })
    }

    /// The code and the first name have to be the same child's: the codes count the children who are there, so one can
    /// be somebody else's by the time that a long conversation uses it.
    fn is_the_child(&self, entry: &Value) -> bool {
        let text = |name: &str| entry.get(name).and_then(Value::as_str);
        let (Some(code), Some(name)) = (text("child"), text("name")) else {
            return false;
        };
        let ids: Vec<Uuid> = self.children.iter().map(|child| child.id).collect();
        let child = family::behind(code, &ids);
        let child = self.children.iter().find(|one| Some(one.id) == child);
        child.is_some_and(|child| {
            let first = child.name.split_whitespace().next().unwrap_or_default();
            same_words(&family::plain(first), name) || same_words(&child.name, name)
        })
    }

    fn name(&self, child: Uuid) -> Option<&str> {
        let child = self.children.iter().find(|one| one.id == child)?;
        child.name.split_whitespace().next()
    }
}

fn same_words(one: &str, other: &str) -> bool {
    let plain = |text: &str| {
        let words: Vec<_> = text.split_whitespace().map(str::to_lowercase).collect();
        words.join(" ")
    };
    plain(one) == plain(other)
}

fn days(chore: &NewChore) -> Days {
    if let Some(date) = chore.date {
        return Days::Once(date);
    }
    let named = chore.days.as_deref().unwrap_or_default();
    match named.is_empty() {
        true => Days::Weekly(Weekdays::EVERY),
        false => Days::Weekly(Weekdays(
            (0..7)
                .filter(|day| named.contains(day))
                .fold(0, |all, day| all | (1 << day)),
        )),
    }
}

/// Whether a new chore would be there twice on a day. A single date doesn't stand in the way of a weekly one.
fn meet(new: Days, there: Days) -> bool {
    match (new, there) {
        (Days::Once(date), there) => there.has(date),
        (Days::Weekly(new), Days::Weekly(there)) => new.0 & there.0 != 0,
        (Days::Weekly(_), Days::Once(_)) => false,
    }
}

const fn words(problem: Problem) -> &'static str {
    match problem {
        Problem::SlotTaken => "Something is planned there by now.",
        Problem::AlreadyThere => "This child has that chore already.",
        Problem::ChildGone => "That child isn’t in the household any more.",
        Problem::DayOver => "That day is over.",
    }
}

const NEXT: &str = "Nothing is changed. A parent has to open the app, look at it and add each entry there. Say so, and never that it is done.";

/// Makes one, or finds that it is there. It is for all parents. The text is for Claude: why it can't.
pub fn propose(
    change: &Change,
    adult: Uuid,
    entries: &[Value],
) -> Result<Result<Value, String>, Fault> {
    let there = There::load(change)?;
    let before = waiting(change, None)?;
    let children: Vec<Uuid> = there.children.iter().map(|child| child.id).collect();
    let highest = family::highest_points(&there.tasks);
    let waits = |what: &What| {
        let mut entries = before.iter().flat_map(|one| &one.entries);
        entries.any(|entry| !entry.added && entry.what == *what)
    };
    let (mut new, mut again, mut refused) = (Vec::new(), 0, Vec::new());
    for (number, entry) in (1..).zip(entries) {
        let is_chore = entry.get("kind").is_some_and(|kind| kind == "chore");
        let what = match is_chore && !there.is_the_child(entry) {
            true => {
                Err("`child` and `name` aren't the same child's. Look at `day` for who is who.")
            }
            false => family::checked(change, entry, &children, highest, &new)?,
        };
        let why = match what {
            Err(why) => why,
            Ok(what) if waits(&what) => {
                again += 1;
                continue;
            }
            Ok(what) if new.iter().any(|one: &Suggestion| twice(&one.what, &what)) => {
                "It is in here twice."
            }
            Ok(what) => match there.problem(change, &what)? {
                Some(problem) => words(problem),
                None => {
                    new.push(Suggestion::new(change, what)?);
                    continue;
                }
            },
        };
        refused.push(json!({"entry": number, "why": why}));
    }
    if new.is_empty() && again == 0 {
        return Ok(Err(format!(
            "Nothing was proposed. {}",
            Value::from(refused)
        )));
    }
    if !new.is_empty() {
        if before.len() >= MOST_WAITING {
            let why = "Nothing was proposed: five proposals wait already. A parent has to add them or put them away in the app first.";
            return Ok(Err(why.into()));
        }
        keep(change, adult, &new)?;
    }
    Ok(Ok(json!({
        "nowWaiting": new.len(), "waitedAlready": again, "notProposed": refused, "next": NEXT,
    })))
}

/// Two chores of one proposal that would be there twice on a day. Meals are looked at in `help_family::checked`.
fn twice(one: &What, other: &What) -> bool {
    match (one, other) {
        (What::Chore(one), What::Chore(other)) => {
            let same = one.child_id == other.child_id && same_words(&one.title, &other.title);
            same && (meet(days(one), days(other)) || meet(days(other), days(one)))
        }
        _ => false,
    }
}

fn keep(change: &Change, adult: Uuid, entries: &[Suggestion]) -> Result<(), Fault> {
    let id = change.new_id()?;
    let date = |one: &Suggestion| match &one.what {
        What::Meal { date, .. } => Some(*date),
        What::Chore(chore) => chore.date,
    };
    // When every entry has a date, nothing of it is left after the last of them.
    let dates: Option<Vec<Date>> = entries.iter().map(date).collect();
    let last = dates.and_then(|dates| dates.into_iter().max());
    let over = last.map(|last| day::start_of(day::add_days(last, 1), &change.now.zone));
    let until = (change.now.at + KEEP_S).min(over.unwrap_or(Moment(i64::MAX)));
    change.run(
        "INSERT INTO claude_proposal (id, adult, at, until, state, entries)
         VALUES (?1->>'id', ?1->>'adult', ?1->>'at', ?1->>'until', 'waiting', ?1->>'entries')",
        json!({
            "id": id, "adult": adult, "at": change.now.at.0, "until": until.0, "entries": sealed(change, id, entries)?,
        }),
    )?;
    jobs::clean_up_daily(change)?;
    change.tell(Topic::Credentials, None); // only parents hear it
    Ok(())
}

fn sealed(change: &Change, id: Uuid, entries: &[Suggestion]) -> Result<String, Fault> {
    let entries = serde_json::to_string(entries)?;
    change.seal(PROPOSAL)?.close_text(&id.to_string(), &entries)
}

/// What became of them, for any parent's Claude. The newest first, as many as fit.
pub fn became(change: &Change, adult: Uuid) -> Result<Value, Fault> {
    let there = There::load(change)?;
    let mut told = Vec::new();
    for one in all(change, None)?.into_iter().rev() {
        let mut entries = Vec::new();
        for entry in one.entries {
            let state = match one.state {
                _ if entry.added => "added",
                State::Away => "put away by a parent",
                _ => match there.problem(change, &entry.what)? {
                    None => "waits for a parent",
                    Some(problem) => words(problem),
                },
            };
            let shown = entry.shown();
            let days = shown.days.as_ref().map(|days| {
                let names = days
                    .iter()
                    .filter_map(|day| family::WEEKDAYS.get(usize::try_from(*day).ok()?));
                names.collect::<Vec<_>>()
            });
            entries.push(json!({
                "title": shown.title, "date": shown.date, "slot": shown.slot, "weekdays": days, "points": shown.points,
                "child": shown.child_id.and_then(|child| there.name(child)), "state": state,
            }));
        }
        let whose = match one.adult == adult {
            true => "this person's Claude",
            false => "another parent's Claude",
        };
        let on = day::date_of(Moment(one.at), &change.now.zone);
        told.push(json!({"on": on, "from": whose, "entries": entries}));
    }
    let (told, left_out) = Room(MOST_BYTES).take(told);
    Ok(seen(match left_out {
        0 => json!({"proposals": told}),
        _ => json!({"proposals": told, "leftOut": left_out}),
    }))
}

/// What waits, for the pages.
pub fn list(change: &Change) -> Result<Vec<ClaudeProposal>, Fault> {
    let waiting = waiting(change, None)?;
    if waiting.is_empty() {
        return Ok(Vec::new());
    }
    let there = There::load(change)?;
    let mut shown = Vec::new();
    for one in waiting {
        let mut entries = Vec::new();
        for entry in one.entries {
            let problem = match entry.added {
                true => None,
                false => there.problem(change, &entry.what)?,
            };
            entries.push(drawn(entry, problem));
        }
        shown.push(ClaudeProposal {
            at: timestamp(Moment(one.at))?,
            entries,
            id: one.id,
            name: one.name,
            until: timestamp(Moment(one.until))?,
        });
    }
    Ok(shown)
}

/// With the fields of a suggestion of AI help, so that the pages draw both in the same way.
fn drawn(entry: Suggestion, problem: Option<Problem>) -> ClaudeEntry {
    let shown = entry.shown();
    ClaudeEntry {
        added: shown.added,
        child_id: shown.child_id,
        date: shown.date,
        days: shown.days,
        id: shown.id,
        kind: match shown.kind {
            HelpSuggestionKind::Meal => ClaudeEntryKind::Meal,
            HelpSuggestionKind::Chore => ClaudeEntryKind::Chore,
        },
        points: shown.points,
        problem,
        slot: shown.slot,
        title: shown.title,
    }
}

/// A parent's tap: one entry, exactly as it was shown, if it still fits at this moment.
pub fn add(change: &Change, caller: &Caller, id: Uuid, entry: Uuid) -> Result<Answer, Fault> {
    let mut found = all(change, Some(id))?.pop().ok_or_else(not_found)?;
    let mut entries = found.entries.iter_mut();
    let one = entries.find(|one| one.id == entry).ok_or_else(not_found)?;
    if one.added {
        return refuse(409, "already_added", "This is added already.");
    }
    if found.state != State::Waiting {
        return Err(not_found());
    }
    if let Some(problem) = There::load(change)?.problem(change, &one.what)? {
        let code = match problem {
            Problem::SlotTaken => "slot_taken",
            Problem::AlreadyThere => "already_there",
            Problem::ChildGone => "child_gone",
            Problem::DayOver => "day_over",
        };
        return refuse(409, code, words(problem));
    }
    family::add(change, caller, &one.what)?;
    one.added = true;
    let state = match found.entries.iter().all(|one| one.added) {
        true => State::Added,
        false => State::Waiting,
    };
    change.run(
        "UPDATE claude_proposal SET entries = ?1->>'entries', state = ?1->>'state' WHERE id = ?1->>'id'",
        json!({"id": id, "entries": sealed(change, id, &found.entries)?, "state": state}),
    )?;
    change.tell(Topic::Credentials, None);
    nothing() // nothing of it stays in the record of the command
}

pub fn put_away(change: &Change, id: Uuid) -> Result<Answer, Fault> {
    if waiting(change, Some(id))?.is_empty() {
        return Err(not_found());
    }
    change.run(
        "UPDATE claude_proposal SET state = 'away' WHERE id = ?1->>'id'",
        json!({"id": id}),
    )?;
    change.tell(Topic::Credentials, None);
    nothing()
}

/// All of them, or those that one parent's Claude made.
pub fn forget(change: &Change, of: Option<Uuid>) -> Result<(), Fault> {
    change.run(
        "DELETE FROM claude_proposal WHERE adult = coalesce(?1->>'of', adult)",
        json!({"of": of}),
    )
}

pub fn clean(change: &Change) -> Result<(), Fault> {
    change.run(
        "DELETE FROM claude_proposal WHERE until <= ?1->>'now'",
        json!({"now": change.now.at.0}),
    )
}
