//! A parent's own Claude, on the household's side: whether it may come in, how often, and what it gets.
//!
//! It comes by `/mcp` (`connector.rs`), and all that can come from there is a [`Wish`]: something to look up
//! (`claude_tools.rs`) or something to propose (`claude_proposals.rs`). It has no way to write a change of its own.
//!
//! The yes for it is another one than for AI help, because more happens: Claude asks whenever it wants to, also while the
//! app is closed, and what it read stays in that parent's chats. Every parent has to give it, and it is looked at with
//! every message. So one no counts from the next message on, for the whole family.
use super::{
    Household, claude_proposals as proposals,
    claude_tools::{self as tools, Wish},
    credentials::Caller,
    live::Topic,
    work::{Change, Look, timestamp},
};
use crate::{
    answer::{Answer, ok},
    door,
    fault::{Fault, must, not_found, refuse},
    settings,
};
use api::{
    requests::{ClaudeChange, ClaudeRead},
    types::{Claude, ClaudeAnswer, ClaudeLastAsked, ClaudeProposalList, ClaudeYours},
};
use rules::Moment;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use uuid::Uuid;

/// What parents say yes to: the words on the page. Whoever lets a tool answer more than they say changes the words, this
/// number and the one beside the words (web/src/routes/claude/terms.ts), and every parent is asked again.
const TERMS: i64 = 1;

/// What the Claude of one parent may send, by the clock's own minutes and hours.
const A_MINUTE: i64 = 60;
const AN_HOUR: i64 = 600;
const PROPOSALS_AN_HOUR: i64 = 30;
/// How many rows of the database it may read in a day, for all parents together. Cloudflare's free plan has five million a
/// day for the whole account, and when they are gone no page works any more. Its day begins at midnight UTC.
const ROWS_A_DAY: i64 = 1_000_000;
const DAY_S: i64 = 24 * 60 * 60;
/// How long the page can say when it was used last.
const SHOWN_S: i64 = 30 * DAY_S;

/// The tables of this file, which no backup has: a yes that was taken back since, or a proposal that was answered since,
/// must not come back with one.
pub const NOT_KEPT: [&str; 3] = ["claude_yes", "claude_use", "claude_proposal"];

pub const STEPS: &[&str] = &[
    "
    -- Each parent's last answer. A yes counts for these terms alone.
    CREATE TABLE claude_yes (
        adult TEXT PRIMARY KEY REFERENCES adult (id),
        yes INTEGER NOT NULL CHECK (yes IN (0, 1)),
        terms INTEGER NOT NULL,
        at INTEGER NOT NULL
    ) STRICT;

    -- For the limits: how often each parent's Claude came in its last minute and hour, and what that read on its last day.
    -- Never what it asked. One row each, so that counting costs next to nothing.
    CREATE TABLE claude_use (
        adult TEXT PRIMARY KEY REFERENCES adult (id),
        minute INTEGER NOT NULL, -- each since 1970
        in_minute INTEGER NOT NULL,
        hour INTEGER NOT NULL,
        in_hour INTEGER NOT NULL,
        proposed INTEGER NOT NULL, -- in this hour
        day INTEGER NOT NULL,
        rows INTEGER NOT NULL, -- read on this day
        asked INTEGER -- when it last used a tool
    ) STRICT;
",
    proposals::TABLE,
];

/// What Claude gets.
#[derive(Serialize, Deserialize)]
pub enum Reply {
    /// No parent here has this address, or not any more.
    Stranger,
    /// A parent hasn't said yes, or took it back.
    Off,
    TooMuch(Limit),
    /// It can't be done, and this text says why.
    Wrong(String),
    Told(Value),
}

/// The limit that is reached.
#[derive(Clone, Copy, Serialize, Deserialize)]
pub enum Limit {
    Minute,
    Hour,
    Proposals,
    Day,
}

/// One message. Nothing waits in here, so nothing changes between the check of the yes and the answer.
pub fn answer(household: &Household, address: &str, wish: &Wish) -> Result<Reply, Fault> {
    let now = household.now()?;
    let before = household.store.rows_read();
    let look = Look::new(&household.store, &now);
    let adult: Option<Uuid> = look.one(
        "SELECT json_quote(id) AS json FROM adult WHERE email = ?1->>'email' AND removed IS NULL",
        json!({"email": door::plain_address(address)}),
    )?;
    let Some(adult) = adult else {
        return Ok(Reply::Stranger);
    };
    let mut used = Use::of(&look, adult)?;
    // One that is over a limit isn't counted, and writes nothing.
    if let Err(limit) = used.count(&look, wish)? {
        return Ok(Reply::TooMuch(limit));
    }
    let reply = household.change(&now, |change| reply(change, adult, wish));
    if !matches!(wish, Wish::Nothing) && matches!(reply, Ok(Reply::Told(_) | Reply::Wrong(_))) {
        used.asked = Some(now.at.0);
    }
    // Also after a fault, or a message that breaks something would be free.
    let read = household.store.rows_read().saturating_sub(before);
    used.rows += i64::try_from(read).unwrap_or(ROWS_A_DAY);
    household.change(&now, |change| used.keep(change))?;
    reply
}

fn reply(change: &Change, adult: Uuid, wish: &Wish) -> Result<Reply, Fault> {
    if matches!(wish, Wish::Nothing) {
        return Ok(Reply::Told(Value::Null));
    }
    if !is_on(change)? {
        return Ok(Reply::Off);
    }
    let told = match wish {
        Wish::Nothing => Ok(Value::Null),
        Wish::Look(ask) => {
            tools::told(change, &Caller::for_claude(adult), ask)?.map_err(str::to_owned)
        }
        Wish::Propose(entries) => proposals::propose(change, adult, entries)?,
        Wish::Proposals => Ok(proposals::became(change, adult)?),
    };
    Ok(told.map_or_else(Reply::Wrong, Reply::Told))
}

/// What one parent's Claude has used.
#[derive(Serialize, Deserialize)]
struct Use {
    adult: Uuid,
    minute: i64,
    in_minute: i64,
    hour: i64,
    in_hour: i64,
    proposed: i64,
    day: i64,
    rows: i64,
    asked: Option<i64>,
}

impl Use {
    /// As it counts now: a minute, an hour or a day that is over counts for nothing.
    fn of(look: &Look, adult: Uuid) -> Result<Self, Fault> {
        let stored: Option<Self> = look.one(
            "SELECT json_object('adult', adult, 'minute', minute, 'in_minute', in_minute, 'hour', hour, 'in_hour', in_hour,
                 'proposed', proposed, 'day', day, 'rows', rows, 'asked', asked) AS json
             FROM claude_use WHERE adult = ?1->>'adult'",
            json!({"adult": adult}),
        )?;
        let at = look.now.at.0;
        let (minute, hour, day) = (at / 60, at / (60 * 60), at / DAY_S);
        let before = stored.as_ref();
        let same_hour = before.filter(|used| used.hour == hour);
        Ok(Self {
            adult,
            minute,
            in_minute: before.map_or(0, |used| {
                if used.minute == minute {
                    used.in_minute
                } else {
                    0
                }
            }),
            hour,
            in_hour: same_hour.map_or(0, |used| used.in_hour),
            proposed: same_hour.map_or(0, |used| used.proposed),
            day,
            rows: before.map_or(0, |used| if used.day == day { used.rows } else { 0 }),
            asked: before.and_then(|used| used.asked),
        })
    }

    /// Counts this message, or says which limit it would be over. One that wants nothing of the family is answered also when
    /// the day's rows are gone, so that Claude still learns which tools there are, and from them why they don't work.
    fn count(&mut self, look: &Look, wish: &Wish) -> Result<Result<(), Limit>, Fault> {
        if self.in_minute >= A_MINUTE {
            return Ok(Err(Limit::Minute));
        }
        if self.in_hour >= AN_HOUR {
            return Ok(Err(Limit::Hour));
        }
        if matches!(wish, Wish::Propose(_)) {
            if self.proposed >= PROPOSALS_AN_HOUR {
                return Ok(Err(Limit::Proposals));
            }
            self.proposed += 1;
        }
        if !matches!(wish, Wish::Nothing) {
            let rows: Option<i64> = look.one(
                "SELECT CAST(coalesce(sum(rows), 0) AS TEXT) AS json FROM claude_use WHERE day = ?1->>'day'",
                json!({"day": self.day}),
            )?;
            if must(rows)? >= ROWS_A_DAY {
                return Ok(Err(Limit::Day));
            }
        }
        self.in_minute += 1;
        self.in_hour += 1;
        Ok(Ok(()))
    }

    fn keep(&self, change: &Change) -> Result<(), Fault> {
        change.run(
            "INSERT INTO claude_use (adult, minute, in_minute, hour, in_hour, proposed, day, rows, asked)
             VALUES (?1->>'adult', ?1->>'minute', ?1->>'in_minute', ?1->>'hour', ?1->>'in_hour', ?1->>'proposed',
                 ?1->>'day', ?1->>'rows', ?1->>'asked')
             ON CONFLICT DO UPDATE SET minute = excluded.minute, in_minute = excluded.in_minute, hour = excluded.hour,
                 in_hour = excluded.in_hour, proposed = excluded.proposed, day = excluded.day, rows = excluded.rows,
                 asked = excluded.asked",
            json!(self),
        )
    }
}

/// Nobody but the parents gets here (`x-actors`). It needs the settings and opens what is sealed, so it is a change.
pub fn read(change: &Change, caller: &Caller, wanted: &ClaudeRead) -> Result<Answer, Fault> {
    match wanted {
        ClaudeRead::GetClaude => ok(&claude(change, caller)?),
        ClaudeRead::ListClaudeProposals => ok(&ClaudeProposalList {
            proposals: match is_on(change)? {
                true => proposals::list(change)?,
                false => Vec::new(),
            },
        }),
    }
}

pub fn change(change: &Change, caller: &Caller, wanted: &ClaudeChange) -> Result<Answer, Fault> {
    match wanted {
        ClaudeChange::AnswerClaude { body } => {
            say(change, must(caller.adult)?, body)?;
            ok(&claude(change, caller)?)
        }
        // Nothing waits while it is off.
        _ if !is_on(change)? => Err(not_found()),
        ClaudeChange::PutAwayClaudeProposal { proposal_id } => {
            proposals::put_away(change, *proposal_id)
        }
        ClaudeChange::AddClaudeEntry {
            proposal_id,
            entry_id,
        } => proposals::add(change, caller, *proposal_id, *entry_id),
    }
}

/// A parent's name, and their answer.
#[derive(Deserialize)]
struct Parent {
    id: Uuid,
    name: String,
    yes: Option<bool>,
    terms: Option<i64>,
    at: Option<i64>,
}

impl Parent {
    /// Every parent, also one who came today.
    fn all(look: &Look) -> Result<Vec<Self>, Fault> {
        look.rows(
            "SELECT json_object('id', adult.id, 'name', adult.name,
                 'yes', json(CASE yes WHEN 1 THEN 'true' WHEN 0 THEN 'false' ELSE 'null' END), 'terms', terms, 'at', at) AS json
             FROM adult LEFT JOIN claude_yes ON claude_yes.adult = adult.id
             WHERE removed IS NULL ORDER BY adult.created, adult.rowid",
            json!({}),
        )
    }

    const fn yours(&self) -> Option<ClaudeYours> {
        match (self.yes, self.terms) {
            (None, _) => None,
            (Some(false), _) => Some(ClaudeYours::No),
            (Some(true), Some(TERMS)) => Some(ClaudeYours::Yes),
            (Some(true), _) => Some(ClaudeYours::Old),
        }
    }

    const fn says_yes(&self) -> bool {
        matches!(self.yours(), Some(ClaudeYours::Yes))
    }
}

/// Whether Claude gets anything now: this server has a sign-in for it, and every parent said yes to these terms.
fn is_on(change: &Change) -> Result<bool, Fault> {
    if settings::claude_audience(change.env).is_none() {
        return Ok(false);
    }
    let parents = Parent::all(change)?;
    Ok(!parents.is_empty() && parents.iter().all(Parent::says_yes))
}

fn claude(change: &Change, caller: &Caller) -> Result<Claude, Fault> {
    let parents = Parent::all(change)?;
    let mine = parents.iter().find(|one| Some(one.id) == caller.adult);
    let missing = parents.iter().filter(|one| !one.says_yes());
    let on = is_on(change)?;
    let since = parents.iter().filter_map(|one| one.at).max();
    #[derive(Deserialize)]
    struct Last {
        at: i64,
        name: String,
    }
    let last: Option<Last> = change.one(
        "SELECT json_object('at', asked, 'name', name) AS json FROM claude_use JOIN adult ON adult.id = adult
         WHERE asked > ?1->>'old' ORDER BY asked DESC LIMIT 1",
        json!({"old": change.now.at.0 - SHOWN_S}),
    )?;
    let last = last.map(|Last { at, name }| {
        let at = timestamp(Moment(at))?;
        Ok::<_, Fault>(ClaudeLastAsked { at, name })
    });
    Ok(Claude {
        available: settings::claude_audience(change.env).is_some(),
        last_asked: last.transpose()?,
        on,
        since: since
            .filter(|_| on)
            .map(|at| timestamp(Moment(at)))
            .transpose()?,
        terms: TERMS,
        waits_for: missing.map(|one| one.name.clone()).collect(),
        yours: mine.and_then(Parent::yours),
    })
}

/// A parent's own yes or no.
fn say(change: &Change, adult: Uuid, body: &ClaudeAnswer) -> Result<(), Fault> {
    // A no is a no, whatever the page showed.
    if body.yes && settings::claude_audience(change.env).is_none() {
        let words = "This server has no sign-in for Claude.";
        return refuse(422, "not_available", words);
    }
    if body.yes && body.terms != TERMS {
        let words = "This changed meanwhile. Reload the page and read it again.";
        return refuse(409, "other_terms", words);
    }
    change.run(
        "INSERT INTO claude_yes (adult, yes, terms, at)
         VALUES (?1->>'adult', iif(?1->>'yes', 1, 0), ?1->>'terms', ?1->>'now')
         ON CONFLICT DO UPDATE SET yes = excluded.yes, terms = excluded.terms, at = excluded.at
         WHERE yes <> excluded.yes OR terms <> excluded.terms",
        json!({"adult": adult, "yes": body.yes, "terms": TERMS, "now": change.now.at.0}),
    )?;
    if !body.yes {
        proposals::forget(change, None)?;
    }
    change.tell(Topic::Credentials, None); // only parents hear it
    Ok(())
}

/// After a restore: everybody is asked again, and nothing waits.
pub fn remove(change: &Change) -> Result<(), Fault> {
    change.run("DELETE FROM claude_yes", json!({}))?;
    proposals::forget(change, None)?;
    change.tell(Topic::Credentials, None);
    Ok(())
}

/// For a parent who is removed, or who signs in with another address from now on: then they haven't answered yet, and
/// what their Claude proposed goes. What it used stays for the limits.
pub fn forget_parent(change: &Change, adult: Uuid) -> Result<(), Fault> {
    proposals::forget(change, Some(adult))?;
    for sql in [
        "DELETE FROM claude_yes WHERE adult = ?1->>'adult'",
        "UPDATE claude_use SET asked = NULL WHERE adult = ?1->>'adult'",
    ] {
        change.run(sql, json!({"adult": adult}))?;
    }
    change.tell(Topic::Credentials, None); // it is off now, or it waited only for them
    Ok(())
}

/// The proposals whose time is up, and counts that no limit and no page needs any more.
pub fn clean(change: &Change) -> Result<(), Fault> {
    proposals::clean(change)?;
    change.run(
        "DELETE FROM claude_use WHERE day < ?1->>'day' AND coalesce(asked, 0) <= ?1->>'old'",
        json!({"day": change.now.at.0 / DAY_S, "old": change.now.at.0 - SHOWN_S}),
    )
}
