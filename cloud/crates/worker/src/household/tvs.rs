//! TVs: which there are, who is watching, and what parents and children do with them. The rules decide
//! (`rules::tv`). Every change loads all TVs, lets the rules work on them, and stores what is different
//! after. Reading does the same and stores nothing.
//!
//! What the house asks and reports is in `house.rs`.
use super::{
    bank,
    credentials::Caller,
    house,
    jobs::Kind as Job,
    live::Topic,
    people,
    push::{self, ForChild, What},
    work::{Change, Look, timestamp},
};
use crate::{
    answer::{Answer, created, nothing, ok},
    fault::{Fault, must, not_found, refuse, stale},
};
use api::{
    access::Kind,
    requests::{TvsChange, TvsRead},
    types::{
        self, Child, ChildTv, DisplayTv, DisplayTvList, DisplayTvSession, DisplayTvSessionWatcher,
        EndedTvSession, ForfeitTvCreditAnswer, NewTv, OpenTvsDuration, OpenedTv, OpenedTvs,
        StartTvSessionWatcher, TvAsked, TvChild, TvCredit, TvEdit, TvHistory, TvList, TvOpening,
        TvOpeningAction, TvPower, TvPrompt, TvPromptAnswer, TvPromptAnswerAnswer, TvPromptAnswered,
        TvPromptAnsweredPrompt, TvPromptAnsweredPromptState, TvPromptSource, TvSession,
        TvSessionEndReason, TvSessionWatcher, TvState, TvStateOpenReason, WaitingTv, Watching,
        WindowStatus,
    },
};
use jiff::Timestamp;
use rules::{
    Asked, Moment, Now, Refusal,
    bank::Bank,
    day::{HoursNow, OpenHours, TimeOfDay, Weekdays},
    rewards::Screen,
    tv::{EARLY_CUT, OpenFor, Power, Question, Session, Tv, Tvs, Viewer, Watcher, Why},
};
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeMap;
use uuid::Uuid;

const MOST_TVS: usize = 50;
/// The most sessions, and the most openings, that the history shows.
const SHOWN: usize = 50;
/// How long a question that is over is still known, for whoever answers it late.
const KEEP_QUESTIONS_S: i64 = 7 * 24 * 60 * 60;
/// A child hears that their time is almost over this long before, or up to a minute later.
const ENDS_SOON_S: i64 = 5 * 60;
const LATE_S: i64 = 60;

pub const STEPS: &[&str] = &["
    CREATE TABLE tv (
        id TEXT PRIMARY KEY,
        -- The house calls it `tv-` and this. A removed TV keeps its row, so no other one ever gets its number:
        -- an old list in the house would let the wrong TV online.
        number INTEGER NOT NULL UNIQUE,
        name TEXT NOT NULL,
        room TEXT,
        power TEXT NOT NULL DEFAULT 'unknown' CHECK (power IN ('on', 'off', 'unknown')),
        power_at INTEGER, -- when that changed
        open_hours TEXT, -- as the contract writes them
        open_until INTEGER, -- a parent opened it until then
        tries_from INTEGER, -- since when it has kept trying to go online
        tried INTEGER, -- when it last did
        quiet_from INTEGER, -- the last 'Not now' or end of a session
        created INTEGER NOT NULL,
        removed INTEGER,
        version INTEGER NOT NULL DEFAULT 1
    ) STRICT;

    -- Who is watching?
    CREATE TABLE tv_question (
        id TEXT PRIMARY KEY,
        tv TEXT NOT NULL REFERENCES tv (id),
        source TEXT NOT NULL CHECK (source IN ('home_assistant', 'router', 'display', 'adult')),
        created INTEGER NOT NULL,
        asked INTEGER NOT NULL, -- when the parents were last told
        over INTEGER -- answered, or it doesn't matter any more
    ) STRICT;
    CREATE UNIQUE INDEX tv_question_open ON tv_question (tv) WHERE over IS NULL;

    CREATE TABLE tv_session (
        id TEXT PRIMARY KEY,
        tv TEXT NOT NULL REFERENCES tv (id),
        child TEXT REFERENCES child (id), -- without one, the parents
        started INTEGER NOT NULL,
        hours_end INTEGER, -- when the child's allowed hours end
        tv_opens INTEGER, -- when the TV's open hours begin
        charged INTEGER NOT NULL CHECK (charged >= 0), -- the seconds already taken from the child's bank
        ended INTEGER CHECK (ended >= started),
        why TEXT CHECK (why IN ('tv_off', 'time_up', 'parent_ended', 'done', 'open_hours', 'parent_override', 'house_silent')),
        CHECK ((ended IS NULL) = (why IS NULL))
    ) STRICT;
    CREATE UNIQUE INDEX tv_session_on ON tv_session (tv) WHERE ended IS NULL;
    CREATE UNIQUE INDEX tv_session_child ON tv_session (child) WHERE ended IS NULL;
    CREATE INDEX tv_session_started ON tv_session (started);

    -- Who opened a TV, or closed it again.
    CREATE TABLE tv_opening (
        id TEXT PRIMARY KEY,
        tv TEXT NOT NULL REFERENCES tv (id),
        action TEXT NOT NULL CHECK (action IN ('open', 'extend', 'close')),
        at INTEGER NOT NULL,
        until INTEGER,
        adult TEXT REFERENCES adult (id),
        assistant INTEGER NOT NULL CHECK (assistant IN (0, 1)), -- it did this for the parent
        session TEXT REFERENCES tv_session (id) -- the one that this ended
    ) STRICT;
    CREATE INDEX tv_opening_at ON tv_opening (at);

    CREATE TABLE house (
        one INTEGER PRIMARY KEY CHECK (one = 1), -- there is at most one row
        asked INTEGER NOT NULL -- when the house last asked which TVs may be on
    ) STRICT;
", "
    -- Whether the parents have heard that it is silent.
    ALTER TABLE house ADD COLUMN told INTEGER NOT NULL DEFAULT 0 CHECK (told IN (0, 1));
", "
    -- The newest `lastChanged` that the house has reported.
    ALTER TABLE tv ADD COLUMN reported INTEGER;
", "
    -- Whether the child has heard that their time is almost over.
    ALTER TABLE tv_session ADD COLUMN warned INTEGER NOT NULL DEFAULT 0 CHECK (warned IN (0, 1));
"];

/// A TV as it is stored.
#[derive(Deserialize)]
pub struct Row {
    pub id: Uuid,
    number: i64,
    name: String,
    room: Option<String>,
    power: TvPower,
    pub power_at: Option<i64>,
    pub reported: Option<i64>,
    open_hours: Option<types::OpenHours>,
    open_until: Option<i64>,
    pub tries_from: Option<i64>,
    pub tried: Option<i64>,
    pub quiet_from: Option<i64>,
    version: i64,
    question: Option<QuestionRow>,
    session: Option<SessionRow>,
}

#[derive(Deserialize)]
struct QuestionRow {
    id: Uuid,
    source: TvPromptSource,
    created: i64,
    asked: i64,
}

#[derive(Deserialize)]
struct SessionRow {
    id: Uuid,
    child: Option<Uuid>,
    started: i64,
    hours_end: Option<i64>,
    tv_opens: Option<i64>,
    charged: i64,
    warned: i64,
}

impl Row {
    /// What the house calls it.
    pub fn key(&self) -> String {
        format!("tv-{}", self.number)
    }

    fn for_rules(&self) -> Result<Tv, Fault> {
        let session = |row: &SessionRow| Session {
            id: row.id,
            watcher: row.child.map_or(Watcher::Parents, Watcher::Child),
            started: Moment(row.started),
            hours_end: row.hours_end.map(Moment),
            tv_opens: row.tv_opens.map(Moment),
            charged: row.charged,
        };
        let question = |row: &QuestionRow| Question {
            id: row.id,
            asked: Moment(row.asked),
        };
        Ok(Tv {
            id: self.id,
            power: match self.power {
                TvPower::On => Power::On,
                TvPower::Off => Power::Off,
                TvPower::Unknown => Power::Unknown,
            },
            open_hours: open_hours(self.open_hours.as_ref())?,
            open_until: self.open_until.map(Moment),
            question: self.question.as_ref().map(question),
            session: self.session.as_ref().map(session),
        })
    }

    fn shown(&self) -> Result<types::Tv, Fault> {
        Ok(types::Tv {
            id: self.id,
            key: self.key(),
            name: self.name.clone(),
            room: self.room.clone(),
            power: self.power,
            power_changed_at: self.power_at.map(|at| timestamp(Moment(at))).transpose()?,
            open_hours: self.open_hours.clone(),
            version: self.version,
        })
    }
}

pub fn open_hours(wire: Option<&types::OpenHours>) -> Result<Option<OpenHours>, Fault> {
    let Some(wire) = wire else {
        return Ok(None);
    };
    let days = wire.days.as_ref().map_or(Weekdays::EVERY, |days| {
        Weekdays(days.iter().fold(0, |all, day| all | (1 << (*day as u8))))
    });
    let (from, to) = (TimeOfDay::parse(&wire.start), TimeOfDay::parse(&wire.end));
    Ok(Some(OpenHours::new(must(from)?, must(to)?, days)?))
}

pub const fn power(power: Power) -> TvPower {
    match power {
        Power::On => TvPower::On,
        Power::Off => TvPower::Off,
        Power::Unknown => TvPower::Unknown,
    }
}

/// All TVs of the household and the children who may watch, as they are now.
pub struct State {
    /// By name, in the same order as in `tvs`.
    rows: Vec<Row>,
    children: Vec<Child>,
    /// As it is stored.
    before: Tvs,
    /// For the rules to work on. What was over is ended already.
    pub tvs: Tvs,
}

impl State {
    /// `credit`: one child's, for a change that is about it. The rules get it even with nothing left, and
    /// even if the child is archived: a reward of theirs can still be canceled.
    pub fn load(look: &Look, credit: Option<(Uuid, Uuid)>) -> Result<Self, Fault> {
        let children = people::children(look, None)?;
        let mut viewers = Vec::new();
        for child in &children {
            let credit = credit.and_then(|(of, id)| (of == child.id).then_some(id));
            if child.archived && credit.is_none() {
                continue;
            }
            viewers.push(Viewer {
                child: child.id,
                hours: bank::hours(look, child.id)?,
                bank: bank::load(look, child.id, Screen::Tv, credit.as_slice())?,
            });
        }
        let rows: Vec<Row> = look.rows(
            "SELECT json_object('id', tv.id, 'number', number, 'name', name, 'room', room, 'power', power,
                'power_at', power_at, 'reported', reported, 'open_hours', json(open_hours), 'open_until', open_until,
                'tries_from', tries_from, 'tried', tried, 'quiet_from', quiet_from, 'version', version,
                'question', json(iif(question.id IS NULL, NULL, json_object('id', question.id, 'source', source,
                    'created', question.created, 'asked', asked))),
                'session', json(iif(session.id IS NULL, NULL, json_object('id', session.id, 'child', child,
                    'started', started, 'hours_end', hours_end, 'tv_opens', tv_opens, 'charged', charged,
                    'warned', warned)))) AS json
             FROM tv LEFT JOIN tv_question AS question ON question.tv = tv.id AND over IS NULL
                LEFT JOIN tv_session AS session ON session.tv = tv.id AND ended IS NULL
             WHERE removed IS NULL ORDER BY name, number",
            json!({}),
        )?;
        let asked: Option<i64> =
            look.one("SELECT CAST(asked AS TEXT) AS json FROM house", json!({}))?;
        let before = Tvs {
            tvs: rows.iter().map(Row::for_rules).collect::<Result<_, _>>()?,
            viewers,
            house_asked: asked.map(Moment),
            ended: Vec::new(),
        };
        let mut tvs = before.clone();
        tvs.settle(look.now);
        Ok(Self {
            rows,
            children,
            before,
            tvs,
        })
    }

    pub fn all(&self) -> impl Iterator<Item = (&Row, &Tv)> {
        self.rows.iter().zip(&self.tvs.tvs)
    }

    /// The TV that asks this question.
    fn asks(&self, question: Uuid) -> Option<(&Row, &Tv)> {
        let asks = |tv: &Tv| tv.question.as_ref().is_some_and(|one| one.id == question);
        self.all().find(|(_, tv)| asks(tv))
    }

    pub fn one(&self, tv: Uuid) -> Result<(&Row, &Tv), Fault> {
        let mut all = self.all();
        all.find(|(row, _)| row.id == tv).ok_or_else(not_found)
    }

    /// Stores what is different now, and tells whoever has to know. `source`: where a new question comes from.
    pub fn save(&self, change: &Change, source: TvPromptSource) -> Result<(), Fault> {
        self.save_with(change, source, None)
    }

    /// `by`: the parent who gives new time.
    fn save_with(
        &self,
        change: &Change,
        source: TvPromptSource,
        by: Option<Uuid>,
    ) -> Result<(), Fault> {
        let Self { before, tvs, .. } = self;
        if tvs.house_asked != before.house_asked {
            change.run(
                "INSERT INTO house (one, asked) VALUES (1, ?1->>'asked')
                 ON CONFLICT (one) DO UPDATE SET asked = excluded.asked",
                json!({"asked": tvs.house_asked.map(|at| at.0)}),
            )?;
        }
        if tvs.tvs == before.tvs && tvs.viewers == before.viewers {
            return Ok(());
        }
        // First, because a TV and a child have one running session at a time.
        for one in &tvs.ended {
            change.run(
                "UPDATE tv_session SET ended = ?1->>'at', why = ?1->>'why', charged = ?1->>'charged' WHERE id = ?1->>'id'",
                json!({"id": one.session.id, "at": one.at.0, "why": reason(one.why), "charged": one.session.charged}),
            )?;
            quiet(change, one.tv, one.at)?;
        }
        for (was, is) in before.tvs.iter().zip(&tvs.tvs) {
            self.save_tv(change, was, is, source)?;
        }
        for (was, is) in before.viewers.iter().zip(&tvs.viewers) {
            if was.bank != is.bank {
                bank::save(change, is.child, Screen::Tv, &is.bank, by)?;
            }
        }
        change.tell(Topic::Tv, None);
        self.wait(change)
    }

    /// Has `settle` run when the next session can be over, and `time_left` before a child's is.
    fn wait(&self, change: &Change) -> Result<(), Fault> {
        for (row, tv) in self.all() {
            let Some((session, _, ends)) = self.ends(tv) else {
                continue;
            };
            let warned = row.session.as_ref();
            let warned = warned.is_some_and(|row| row.id == session.id && row.warned == 1);
            let soon = ends + -ENDS_SOON_S;
            if !warned && soon > change.now.at {
                change.later(Job::TvTimeLeft, &session.id.to_string(), soon)?;
            }
        }
        match self.tvs.settle_at() {
            Some(at) => change.later(Job::EndTvTime, "", at),
            None => Ok(()),
        }
    }

    /// The child who is watching with their own time, and when that is over. Nothing if the TV is open to
    /// everybody by then: they can go on.
    fn ends<'a>(&self, tv: &'a Tv) -> Option<(&'a Session, Uuid, Moment)> {
        let session = tv.session.as_ref()?;
        match (session.watcher, self.tvs.planned_end(session)) {
            (Watcher::Child(child), (ends, Why::TimeUp)) => Some((session, child, ends)),
            _ => None,
        }
    }

    /// Whether this child could start their own time on this TV now, as the rules see it.
    fn could_start(&self, tv: Uuid, child: Uuid, now: &Now) -> bool {
        let mut tvs = self.tvs.clone();
        tvs.start_own(tv, child, Uuid::nil(), now).is_ok()
    }

    /// Tells the children who could start their own time that this TV asks. Whether any of them gets it.
    fn tell_children(&self, change: &Change, tv: Uuid, question: Uuid) -> Result<bool, Fault> {
        let mut told = false;
        for viewer in &self.tvs.viewers {
            if self.could_start(tv, viewer.child, change.now) {
                told |= push::child(change, viewer.child, ForChild::TvAsks(question))?;
            }
        }
        Ok(told)
    }

    fn save_tv(
        &self,
        change: &Change,
        was: &Tv,
        is: &Tv,
        source: TvPromptSource,
    ) -> Result<(), Fault> {
        let now = change.now.at.0;
        if was.power != is.power {
            change.run(
                // One that is off isn't trying any more.
                "UPDATE tv SET power = ?1->>'power', power_at = ?1->>'now',
                    tries_from = iif(?1->>'power' = 'off', NULL, tries_from), tried = iif(?1->>'power' = 'off', NULL, tried)
                 WHERE id = ?1->>'id'",
                json!({"id": is.id, "power": power(is.power), "now": now}),
            )?;
        }
        if was.open_until != is.open_until {
            change.run(
                "UPDATE tv SET open_until = ?1->>'until' WHERE id = ?1->>'id'",
                json!({"id": is.id, "until": is.open_until.map(|at| at.0)}),
            )?;
        }
        if was.question != is.question {
            let id = |tv: &Tv| tv.question.as_ref().map(|question| question.id);
            if let Some(gone) = id(was).filter(|gone| id(is) != Some(*gone)) {
                change.run(
                    "UPDATE tv_question SET over = ?1->>'now' WHERE id = ?1->>'id'",
                    json!({"id": gone, "now": now}),
                )?;
                push::parents(change, What::Answered(gone))?;
            }
            if let Some(Question { id, asked }) = &is.question {
                change.run(
                    "INSERT INTO tv_question (id, tv, source, created, asked)
                     VALUES (?1->>'id', ?1->>'tv', ?1->>'source', ?1->>'asked', ?1->>'asked')
                     ON CONFLICT (id) DO UPDATE SET asked = excluded.asked",
                    json!({"id": id, "tv": is.id, "source": source, "asked": asked.0}),
                )?;
                // It was turned on, and nobody asked for a parent. A child who can answer on their own device
                // hears it with a sound, so the parents don't.
                let turned_on = matches!(
                    source,
                    TvPromptSource::HomeAssistant | TvPromptSource::Router
                );
                let quietly = turned_on && self.tell_children(change, is.id, *id)?;
                let what = if quietly {
                    What::AskedQuietly
                } else {
                    What::Asked
                };
                push::parents(change, what(*id))?;
            }
        }
        if was.session != is.session
            && let Some(session) = &is.session
        {
            let child = match session.watcher {
                Watcher::Parents => None,
                Watcher::Child(child) => Some(child),
            };
            change.run(
                "INSERT INTO tv_session (id, tv, child, started, hours_end, tv_opens, charged)
                 VALUES (?1->>'id', ?1->>'tv', ?1->>'child', ?1->>'started', ?1->>'hours_end', ?1->>'tv_opens', ?1->>'charged')
                 ON CONFLICT (id) DO UPDATE SET tv_opens = excluded.tv_opens, charged = excluded.charged",
                json!({
                    "id": session.id, "tv": is.id, "child": child, "started": session.started.0,
                    "hours_end": session.hours_end.map(|at| at.0), "tv_opens": session.tv_opens.map(|at| at.0),
                    "charged": session.charged,
                }),
            )?;
        }
        Ok(())
    }
}

/// Nobody is asked about this TV again for a while (`house.rs`).
fn quiet(change: &Change, tv: Uuid, from: Moment) -> Result<(), Fault> {
    change.run(
        "UPDATE tv SET quiet_from = ?1->>'from' WHERE id = ?1->>'id'",
        json!({"id": tv, "from": from.0}),
    )
}

const fn reason(why: Why) -> TvSessionEndReason {
    match why {
        Why::TvOff => TvSessionEndReason::TvOff,
        Why::TimeUp => TvSessionEndReason::TimeUp,
        Why::Done => TvSessionEndReason::Done,
        Why::ParentEnded => TvSessionEndReason::ParentEnded,
        Why::OpenHours => TvSessionEndReason::OpenHours,
        Why::ParentOpened => TvSessionEndReason::ParentOverride,
        Why::HouseSilent => TvSessionEndReason::HouseSilent,
    }
}

/// A job: ends what is over. While the house keeps asking, a child's session goes on and so does this.
pub fn settle(change: &Change) -> Result<(), Fault> {
    let state = State::load(change, None)?;
    state.save(change, TvPromptSource::Adult)?;
    state.wait(change)
}

/// A job: tells a child, once for each session, that their time is almost over. It may have changed since
/// this was planned.
pub fn time_left(change: &Change, session: &str) -> Result<(), Fault> {
    let state = State::load(change, None)?;
    let mut all = state.all().filter_map(|(_, tv)| state.ends(tv));
    let Some((session, child, ends)) = all.find(|(on, ..)| on.id.to_string() == session) else {
        return Ok(());
    };
    let left = ends - change.now.at;
    if left > ENDS_SOON_S {
        return state.wait(change);
    }
    // Too late, or they never had more than this. If they get more, `wait` plans it again.
    if left <= ENDS_SOON_S - LATE_S || ends - session.started <= ENDS_SOON_S {
        return Ok(());
    }
    let first: Vec<bool> = change.returning(
        "UPDATE tv_session SET warned = 1 WHERE id = ?1->>'id' AND warned = 0 RETURNING 'true' AS json",
        json!({"id": session.id}),
    )?;
    if !first.is_empty() {
        push::child(change, child, ForChild::TvEnding(session.id))?;
    }
    Ok(())
}

/// If this child's time with this session is over in five minutes: until when that can be said.
pub fn ends_soon(look: &Look, session: Uuid, child: Uuid) -> Result<Option<Moment>, Fault> {
    let state = State::load(look, None)?;
    let mut all = state.all().filter_map(|(_, tv)| state.ends(tv));
    let on = all.find(|(on, of, _)| on.id == session && *of == child);
    let until = on.map(|(_, _, ends)| ends + (LATE_S - ENDS_SOON_S));
    Ok(until.filter(|until| (1..=LATE_S).contains(&(*until - look.now.at))))
}

/// Whether the TV that asks this question still does, and this child could start their own time on it.
pub fn may_start(look: &Look, question: Uuid, child: Uuid) -> Result<bool, Fault> {
    let state = State::load(look, None)?;
    let tv = state.asks(question).map(|(row, _)| row.id);
    Ok(tv.is_some_and(|tv| state.could_start(tv, child, look.now)))
}

/// The name of the TV that asks this question, and the children who could watch on it now.
pub fn asks(look: &Look, question: Uuid) -> Result<Option<(String, Vec<Child>)>, Fault> {
    let mut state = State::load(look, None)?;
    let Some(name) = state.asks(question).map(|(row, _)| row.name.clone()) else {
        return Ok(None);
    };
    let tvs = &state.tvs;
    state.children.retain(|child| {
        let watcher = Some(Watcher::Child(child.id));
        let mut tvs = tvs.clone();
        tvs.answer(question, watcher, Uuid::nil(), look.now).is_ok()
    });
    Ok(Some((name, state.children)))
}

/// The TV and the child of a session that is running, and the minutes they have for it from now on.
pub fn watching_own(look: &Look, session: Uuid) -> Result<Option<(String, Child, i64)>, Fault> {
    let state = State::load(look, None)?;
    let running = |(row, tv): (&Row, &Tv)| {
        let on = tv.session.as_ref().filter(|on| on.id == session)?;
        let theirs = |child: &&Child| on.watcher == Watcher::Child(child.id);
        let child = state.children.iter().find(theirs)?.clone();
        let left = state.tvs.planned_end(on).0 - look.now.at;
        Some((row.name.clone(), child, (left + 59) / 60))
    };
    let mut all = state.all();
    Ok(all.find_map(running))
}

/// `bank::changed` for TV time. A session that is running is charged up to now before `work` sees the
/// bank, and ends if `work` leaves it no time.
pub fn bank_changed<T>(
    change: &Change,
    child: Uuid,
    credit: Uuid,
    by: Option<Uuid>,
    work: impl FnOnce(&mut Bank) -> Result<T, Fault>,
) -> Result<T, Fault> {
    let mut state = State::load(change, Some((child, credit)))?;
    let done = work(state.tvs.bank(child, change.now)?)?;
    state.tvs.settle(change.now);
    state.save_with(change, TvPromptSource::Adult, by)?;
    Ok(done)
}

/// The seconds used of each credit that has time left, with what is running now, which isn't stored yet.
pub fn used_now(look: &Look) -> Result<BTreeMap<Uuid, i64>, Fault> {
    let mut state = State::load(look, None)?;
    let children: Vec<Uuid> = state.tvs.viewers.iter().map(|one| one.child).collect();
    let mut used = BTreeMap::new();
    for child in children {
        let bank = state.tvs.bank(child, look.now)?;
        used.extend(bank.credits.iter().map(|credit| (credit.id, credit.used)));
    }
    Ok(used)
}

/// Ends what a child is watching. Before they are archived: after it they have no bank to charge.
pub fn child_leaves(change: &Change, child: Uuid) -> Result<(), Fault> {
    let mut state = State::load(change, None)?;
    let watching = state.watching(child).map(|(row, _)| row.id);
    if let Some(tv) = watching {
        state.tvs.stop(tv, Why::ParentEnded, change.now)?;
    }
    state.save(change, TvPromptSource::Adult)
}

/// Part of the daily cleanup.
pub fn clean(change: &Change) -> Result<(), Fault> {
    change.run(
        "DELETE FROM tv_question WHERE over < ?1->>'before'",
        json!({"before": change.now.at.0 - KEEP_QUESTIONS_S}),
    )
}

pub fn read(look: &Look, caller: &Caller, wanted: TvsRead) -> Result<Answer, Fault> {
    match wanted {
        TvsRead::ListTvs => ok(&State::load(look, None)?.list(look, caller)?),
        TvsRead::DisplayTvs => ok(&State::load(look, None)?.display(look)?),
        TvsRead::ChildTv { child_id } => ok(&of_child(look, child_id)?),
        TvsRead::TvHistory => ok(&TvHistory {
            sessions: ended(look, None)?,
            openings: openings(look)?,
        }),
        TvsRead::TvAllowances => Err(not_found()), // `house.rs` answers it, because it notes something
    }
}

/// Those that nobody has answered.
pub fn questions(look: &Look) -> Result<Vec<Uuid>, Fault> {
    let state = State::load(look, None)?;
    let questions = state.tvs.tvs.iter().filter_map(|tv| tv.question.as_ref());
    Ok(questions.map(|question| question.id).collect())
}

/// The TVs that ask who is watching, for the inbox.
pub fn asking(look: &Look, caller: &Caller) -> Result<TvList, Fault> {
    let mut list = State::load(look, None)?.list(look, caller)?;
    list.tvs.retain(|tv| tv.prompt.is_some());
    Ok(list)
}

pub fn change(change: &Change, caller: &Caller, wanted: TvsChange) -> Result<Answer, Fault> {
    match wanted {
        TvsChange::CreateTv { body } => create(change, &body),
        TvsChange::UpdateTv { tv_id, body } => update(change, tv_id, &body),
        TvsChange::RemoveTv { tv_id } => remove(change, tv_id),
        TvsChange::OpenTvs { body } => {
            let mut state = State::load(change, None)?;
            let chosen = state.chosen(body.all, body.tv_ids)?;
            let how_long = match body.duration {
                OpenTvsDuration::H1 => OpenFor::Hour,
                OpenTvsDuration::H2 => OpenFor::TwoHours,
                OpenTvsDuration::AllDay => OpenFor::AllDay,
            };
            for tv in &chosen {
                state.tvs.open(*tv, how_long, change.now)?;
            }
            state.opened(change, caller, TvOpeningAction::Open, &chosen)
        }
        TvsChange::ExtendTvs { body } => {
            let mut state = State::load(change, None)?;
            let mut chosen = state.chosen(body.all, body.tv_ids)?;
            if body.all == Some(true) {
                let open = |tv: &Tv| tv.open_until.is_some_and(|until| until > change.now.at);
                chosen.retain(|id| state.one(*id).is_ok_and(|(_, tv)| open(tv)));
                if chosen.is_empty() {
                    return Err(Refusal::NotOpen.into());
                }
            }
            for tv in &chosen {
                state.tvs.keep_open(*tv, change.now)?;
            }
            state.opened(change, caller, TvOpeningAction::Extend, &chosen)
        }
        TvsChange::CloseTvs { body } => {
            let mut state = State::load(change, None)?;
            let chosen = state.chosen(body.all, body.tv_ids)?;
            for tv in &chosen {
                state.tvs.close(*tv)?;
            }
            state.opened(change, caller, TvOpeningAction::Close, &chosen)
        }
        TvsChange::StartTvSession { tv_id, body } => {
            let watcher = match (body.watcher, body.child_id) {
                (StartTvSessionWatcher::Parents, None) => Watcher::Parents,
                (StartTvSessionWatcher::Child, Some(child)) => viewer(change, caller, child)?,
                _ => return invalid_answer(),
            };
            let mut state = State::load(change, None)?;
            let id = change.new_id()?;
            state.tvs.start(tv_id, watcher, id, change.now)?;
            state.save(change, TvPromptSource::Adult)?;
            ok(&running(change, tv_id)?)
        }
        TvsChange::WatchTv { child_id, body } => {
            people::live_child(change, child_id)?;
            let mut state = State::load(change, None)?;
            let (tv, id) = (body.tv_id, change.new_id()?);
            state.tvs.start_own(tv, child_id, id, change.now)?;
            state.save(change, TvPromptSource::Adult)?;
            push::parents(change, What::WatchesOwn(id))?;
            ok(&running(change, tv)?)
        }
        TvsChange::AnswerTvPrompt { prompt_id, body } => answer(change, caller, prompt_id, &body),
        TvsChange::EndTvSession { tv_id } => {
            State::load(change, None)?.end(change, tv_id, Why::ParentEnded)
        }
        TvsChange::DoneWatching { tv_id } => {
            let mut state = State::load(change, None)?;
            let theirs = |session: &Session| match session.watcher {
                Watcher::Parents => false,
                Watcher::Child(child) => caller.may_act_for(child),
            };
            let of_child = matches!(caller.kind, Kind::Device | Kind::DeviceWeb);
            let session = state.one(tv_id)?.1.session.as_ref();
            if of_child && session.is_some_and(|session| !theirs(session)) {
                let words = "Only the child watching can say they are done.";
                return refuse(403, "not_your_session", words);
            }
            state.end(change, tv_id, Why::Done)
        }
        TvsChange::AskForTv { tv_id } => {
            let mut state = State::load(change, None)?;
            let asked = state.tvs.ask(tv_id, change.new_id()?, change.now)?;
            let source = match caller.kind {
                Kind::Display => TvPromptSource::Display,
                _ => TvPromptSource::Adult,
            };
            state.save(change, source)?;
            let on = asked == Asked::On;
            ok(&TvAsked { on, asking: !on })
        }
        TvsChange::ForfeitTvCredit {
            child_id,
            credit_id,
            ..
        } => {
            let take_back = |bank: &mut Bank| Ok(bank.take_back(credit_id)?);
            let forfeited_seconds = bank_changed(change, child_id, credit_id, None, take_back)?;
            ok(&ForfeitTvCreditAnswer {
                forfeited_seconds,
                tv: of_child(change, child_id)?,
            })
        }
        TvsChange::ReportTvAttempts { body } => house::attempts(change, &body.attempts),
        TvsChange::ReportTvPower { body } => house::power(change, &body),
    }
}

fn create(change: &Change, new: &NewTv) -> Result<Answer, Fault> {
    if State::load(change, None)?.rows.len() >= MOST_TVS {
        let words = format!("A household can have at most {MOST_TVS} TVs.");
        return refuse(409, "too_many_tvs", words);
    }
    let hours = new.open_hours.as_ref().and_then(Option::as_ref);
    open_hours(hours)?;
    let room = new.room.as_ref().and_then(Option::as_deref);
    let id = change.new_id()?;
    change.run(
        "INSERT INTO tv (id, number, name, room, open_hours, created)
         SELECT ?1->>'id', coalesce(max(number), 0) + 1, ?1->>'name', ?1->>'room', ?1->>'hours', ?1->>'now' FROM tv",
        json!({
            "id": id, "name": new.name.trim(), "room": room.map(str::trim), "hours": hours, "now": change.now.at.0,
        }),
    )?;
    change.tell(Topic::Tv, None);
    created(&State::load(change, None)?.one(id)?.0.shown()?)
}

fn update(change: &Change, tv: Uuid, edit: &TvEdit) -> Result<Answer, Fault> {
    let mut state = State::load(change, None)?;
    if state.one(tv)?.0.version != edit.expected_version {
        return Err(stale("TV"));
    }
    let hours = open_hours(edit.open_hours.as_ref())?;
    state.tvs.set_open_hours(tv, hours, change.now)?;
    state.save(change, TvPromptSource::Adult)?;
    change.run(
        "UPDATE tv SET name = ?1->>'name', room = ?1->>'room', open_hours = ?1->>'hours', version = version + 1
         WHERE id = ?1->>'id'",
        json!({
            "id": tv, "name": edit.name.trim(), "room": edit.room.as_deref().map(str::trim),
            "hours": edit.open_hours,
        }),
    )?;
    change.tell(Topic::Tv, None);
    ok(&State::load(change, None)?.one(tv)?.0.shown()?)
}

fn remove(change: &Change, tv: Uuid) -> Result<Answer, Fault> {
    let mut state = State::load(change, None)?;
    state.tvs.stop(tv, Why::ParentEnded, change.now)?;
    if let Some(tv) = state.tvs.tvs.iter_mut().find(|one| one.id == tv) {
        tv.question = None;
    }
    state.save(change, TvPromptSource::Adult)?;
    change.run(
        "UPDATE tv SET removed = ?1->>'now' WHERE id = ?1->>'id'",
        json!({"id": tv, "now": change.now.at.0}),
    )?;
    change.tell(Topic::Tv, None);
    nothing()
}

fn answer(
    change: &Change,
    caller: &Caller,
    question: Uuid,
    given: &TvPromptAnswer,
) -> Result<Answer, Fault> {
    let watcher = match (given.answer, given.child_id) {
        (TvPromptAnswerAnswer::Parents, None) => Some(Watcher::Parents),
        (TvPromptAnswerAnswer::Child, Some(child)) => Some(viewer(change, caller, child)?),
        (TvPromptAnswerAnswer::NotNow, None) => None,
        _ => return invalid_answer(),
    };
    let tv: Option<Uuid> = change.one(
        "SELECT json_quote(tv) AS json FROM tv_question WHERE id = ?1->>'id'",
        json!({"id": question}),
    )?;
    let tv = tv.ok_or_else(not_found)?;
    let mut state = State::load(change, None)?;
    let session = change.new_id()?;
    state.tvs.answer(question, watcher, session, change.now)?;
    // Nothing about a question changes while it is open.
    if given.expected_version != 1 {
        return Err(stale("question"));
    }
    state.save(change, TvPromptSource::Adult)?;
    let (state, session) = match watcher {
        Some(_) => (
            TvPromptAnsweredPromptState::Answered,
            Some(running(change, tv)?),
        ),
        None => {
            quiet(change, tv, change.now.at)?;
            (TvPromptAnsweredPromptState::Dismissed, None)
        }
    };
    let prompt = TvPromptAnsweredPrompt {
        id: question,
        version: 2,
        state,
    };
    ok(&TvPromptAnswered { prompt, session })
}

/// A child whom this caller lets watch.
fn viewer(change: &Change, caller: &Caller, child: Uuid) -> Result<Watcher, Fault> {
    if !caller.may_act_for(child) {
        return Err(not_found());
    }
    people::live_child(change, child)?;
    Ok(Watcher::Child(child))
}

fn invalid_answer<T>() -> Result<T, Fault> {
    let words = "Choose a child for a child's session, and none otherwise.";
    refuse(422, "invalid_answer", words)
}

/// What is on this TV now.
fn running(look: &Look, tv: Uuid) -> Result<TvSession, Fault> {
    let state = State::load(look, None)?;
    let (row, tv) = state.one(tv)?;
    state.session(look, row, must(tv.session.as_ref())?)
}

impl State {
    /// All of them or those that are listed.
    fn chosen(&self, all: Option<bool>, listed: Option<Vec<Uuid>>) -> Result<Vec<Uuid>, Fault> {
        let chosen = match (all, listed) {
            (Some(true), None) => self.rows.iter().map(|tv| tv.id).collect(),
            (None | Some(false), Some(listed)) => listed,
            _ => {
                let words = "Choose every TV or list some, not both.";
                return refuse(422, "choose_tvs", words);
            }
        };
        if chosen.is_empty() {
            return refuse(409, "no_tvs", "There are no TVs.");
        }
        Ok(chosen)
    }

    /// Stores what a parent did with these TVs, for the history too, and says how they are now.
    fn opened(
        &self,
        change: &Change,
        caller: &Caller,
        action: TvOpeningAction,
        chosen: &[Uuid],
    ) -> Result<Answer, Fault> {
        self.save(change, TvPromptSource::Adult)?;
        let was_open = |id: Uuid| {
            let mut before = self.before.tvs.iter();
            let until = before.find(|tv| tv.id == id).and_then(|tv| tv.open_until);
            until.is_some_and(|until| until > change.now.at)
        };
        let mut over = Vec::new();
        for tv in chosen {
            if action == TvOpeningAction::Close && !was_open(*tv) {
                continue;
            }
            let mut ended = self.tvs.ended.iter();
            let ended = ended.find(|one| one.tv == *tv && one.why == Why::ParentOpened);
            let session = ended.map(|one| one.session.id);
            over.extend(session);
            change.run(
                "INSERT INTO tv_opening (id, tv, action, at, until, adult, assistant, session)
                 VALUES (?1->>'id', ?1->>'tv', ?1->>'action', ?1->>'now', ?1->>'until', ?1->>'adult',
                    ?1->>'assistant', ?1->>'session')",
                json!({
                    "id": change.new_id()?, "tv": tv, "action": action, "now": change.now.at.0,
                    "until": self.one(*tv)?.1.open_until.map(|at| at.0), "adult": caller.adult,
                    "assistant": i64::from(caller.kind == Kind::Assistant), "session": session,
                }),
            )?;
        }
        let shown = |(row, tv): (&Row, &Tv)| {
            let closes = tv.closes(change.now.at, &change.now.zone);
            Ok(OpenedTv {
                id: row.id,
                name: row.name.clone(),
                open_until: opened_until(change, tv)?,
                open_closes_at: closes.map(timestamp).transpose()?,
            })
        };
        let tvs = self.all().filter(|(row, _)| chosen.contains(&row.id));
        ok(&OpenedTvs {
            server_time: change.time()?,
            ended_sessions: ended(change, Some(&over))?,
            tvs: tvs.map(shown).collect::<Result<_, Fault>>()?,
        })
    }

    fn end(&mut self, change: &Change, tv: Uuid, why: Why) -> Result<Answer, Fault> {
        self.tvs.stop(tv, why, change.now)?;
        self.save(change, TvPromptSource::Adult)?;
        let over = self.tvs.ended.iter().find(|one| one.tv == tv);
        let over: Vec<Uuid> = over.map(|one| one.session.id).into_iter().collect();
        ok(&EndedTvSession {
            session: ended(change, Some(&over))?.pop(),
        })
    }

    /// The TV that a child is watching.
    fn watching(&self, child: Uuid) -> Option<(&Row, &Session)> {
        let mut on = self
            .all()
            .filter_map(|(row, tv)| Some((row, tv.session.as_ref()?)));
        on.find(|(_, session)| session.watcher == Watcher::Child(child))
    }

    fn viewer(&self, child: Uuid) -> Option<&Viewer> {
        self.tvs.viewers.iter().find(|viewer| viewer.child == child)
    }

    /// The seconds that a child has now, also while they are running.
    fn left(&self, look: &Look, child: Uuid) -> i64 {
        let banked = self.viewer(child).map_or(0, |viewer| viewer.bank.left());
        let watching = self.watching(child);
        let owed = watching.map_or(0, |(_, on)| look.now.at - on.started - on.charged);
        banked - owed
    }

    fn hours(&self, look: &Look, child: Uuid) -> Option<HoursNow> {
        Some(self.viewer(child)?.hours.as_ref()?.status(look.now))
    }

    /// One that is running.
    fn session(&self, look: &Look, row: &Row, session: &Session) -> Result<TvSession, Fault> {
        let now = look.now.at;
        let (ends, _) = self.tvs.planned_end(session);
        let child = match session.watcher {
            Watcher::Parents => None,
            Watcher::Child(child) => Some(child),
        };
        let named = self.children.iter().find(|one| Some(one.id) == child);
        Ok(TvSession {
            id: session.id,
            tv_id: row.id,
            tv_name: row.name.clone(),
            watcher: match child {
                None => TvSessionWatcher::Parents,
                Some(_) => TvSessionWatcher::Child,
            },
            child_id: child,
            child_name: named.map(|child| child.name.clone()),
            started_at: timestamp(session.started)?,
            ended_at: None,
            end_reason: None,
            ends_at: Some(timestamp(ends)?),
            seconds_remaining: Some(ends - now),
            ends_with_hours: session.hours_end == Some(ends)
                && child.is_some_and(|child| now + self.left(look, child) > ends),
            watched_seconds: now - session.started,
        })
    }

    fn list(&self, look: &Look, caller: &Caller) -> Result<TvList, Fault> {
        let with_device: Vec<Uuid> = look.rows(
            "SELECT DISTINCT json_quote(value) AS json FROM credential, json_each(children) WHERE kind = 'device'",
            json!({}),
        )?;
        let child = |child: &Child| {
            let hours = self.hours(look, child.id);
            let left = self.left(look, child.id);
            let watching = self.watching(child.id).map(|(row, _)| row.id);
            let closed = matches!(hours, Some(HoursNow::Closed { .. }));
            let can_watch = left > EARLY_CUT && !closed && watching.is_none();
            Ok(TvChild {
                child_id: child.id,
                name: child.name.clone(),
                color: child.color,
                tv_seconds_remaining: left,
                watching_tv_id: watching,
                hours: hours.map(window).transpose()?,
                can_watch,
                can_start_own: can_watch && with_device.contains(&child.id),
            })
        };
        let tvs = self.all().map(|(row, tv)| self.tv(look, row, tv));
        let theirs = |child: &&Child| !child.archived && caller.may_act_for(child.id);
        let children = self.children.iter().filter(theirs).map(child);
        Ok(TvList {
            server_time: look.time()?,
            tvs: tvs.collect::<Result<_, _>>()?,
            children: children.collect::<Result<_, Fault>>()?,
        })
    }

    fn tv(&self, look: &Look, row: &Row, tv: &Tv) -> Result<TvState, Fault> {
        let types::Tv {
            id,
            key,
            name,
            room,
            power,
            power_changed_at,
            open_hours,
            version,
        } = row.shown()?;
        let (at, zone) = (look.now.at, &look.now.zone);
        let closes = tv.closes(at, zone);
        let hours = tv
            .open_hours
            .and_then(|hours| match hours.closes(at, zone) {
                Some(closes) => Some(HoursNow::Open { closes }),
                None => hours.next(at, zone).map(|opens| HoursNow::Closed { opens }),
            });
        let prompt = |question: &QuestionRow| {
            Ok::<_, Fault>(TvPrompt {
                id: question.id,
                version: 1,
                source: question.source,
                created_at: timestamp(Moment(question.created))?,
            })
        };
        let question = row.question.as_ref().filter(|_| tv.question.is_some());
        let session = tv.session.as_ref();
        let session = session.map(|session| self.session(look, row, session));
        Ok(TvState {
            id,
            key,
            name,
            room,
            power,
            power_changed_at,
            open_hours,
            version,
            open: closes.is_some(),
            open_closes_at: closes.map(timestamp).transpose()?,
            open_until: opened_until(look, tv)?,
            open_reason: closes.map(|_| match hours {
                Some(HoursNow::Open { .. }) => TvStateOpenReason::OpenHours,
                _ => TvStateOpenReason::Parent,
            }),
            open_hours_now: hours.map(window).transpose()?,
            prompt: question.map(prompt).transpose()?,
            session: session.transpose()?,
        })
    }

    /// For the wall: no keys, and no countdown for the parents.
    fn display(&self, look: &Look) -> Result<DisplayTvList, Fault> {
        let session = |session: TvSession| {
            let child = session.child_id.is_some();
            DisplayTvSession {
                watcher: match session.watcher {
                    TvSessionWatcher::Parents => DisplayTvSessionWatcher::Parents,
                    TvSessionWatcher::Child => DisplayTvSessionWatcher::Child,
                },
                child_id: session.child_id,
                child_name: session.child_name,
                ends_at: session.ends_at.filter(|_| child),
                seconds_remaining: session.seconds_remaining.filter(|_| child),
            }
        };
        let tv = |(row, tv): (&Row, &Tv)| {
            let tv = self.tv(look, row, tv)?;
            Ok(DisplayTv {
                id: tv.id,
                name: tv.name,
                room: tv.room,
                power: tv.power,
                asking: tv.prompt.is_some(),
                open_closes_at: tv.open_closes_at,
                open_until: tv.open_until,
                session: tv.session.map(session),
            })
        };
        Ok(DisplayTvList {
            server_time: look.time()?,
            tvs: self.all().map(tv).collect::<Result<_, Fault>>()?,
        })
    }
}

fn opened_until(look: &Look, tv: &Tv) -> Result<Option<Timestamp>, Fault> {
    let until = tv.open_until.filter(|until| *until > look.now.at);
    until.map(timestamp).transpose()
}

fn window(hours: HoursNow) -> Result<WindowStatus, Fault> {
    Ok(match hours {
        HoursNow::Open { closes } => WindowStatus {
            open: true,
            closes_at: Some(timestamp(closes)?),
            opens_at: None,
        },
        HoursNow::Closed { opens } => WindowStatus {
            open: false,
            closes_at: None,
            opens_at: Some(timestamp(opens)?),
        },
    })
}

/// A child's TV time, as their own page shows it.
pub fn of_child(look: &Look, child: Uuid) -> Result<ChildTv, Fault> {
    let state = State::load(look, None)?;
    let watching = state.watching(child).map(|(row, session)| {
        let session = state.session(look, row, session)?;
        Ok::<_, Fault>(Watching {
            tv_id: session.tv_id,
            tv_name: session.tv_name,
            ends_at: must(session.ends_at)?,
            seconds_remaining: must(session.seconds_remaining)?,
            ends_with_hours: session.ends_with_hours,
        })
    });
    let asks = state.all().filter(|(_, tv)| tv.question.is_some());
    let mut asking: Vec<&Row> = asks.map(|(row, _)| row).collect();
    asking.sort_by_key(|row| row.question.as_ref().map(|question| question.created));
    let waiting = |row: &Row| WaitingTv {
        tv_id: row.id,
        tv_name: row.name.clone(),
        room: row.room.clone(),
    };
    Ok(ChildTv {
        server_time: look.time()?,
        seconds_remaining: state.left(look, child),
        credits: credits(look, child)?,
        waiting: asking.into_iter().map(waiting).collect(),
        watching: watching.transpose()?,
        hours: state.hours(look, child).map(window).transpose()?,
    })
}

/// Those with some time left, in the order in which they are used.
fn credits(look: &Look, child: Uuid) -> Result<Vec<TvCredit>, Fault> {
    look.rows(
        // The patch leaves out what is null, as the contract does.
        "SELECT json_patch('{}', json_object('id', credit.id, 'source', iif(credit.redemption IS NULL, 'grant', 'redemption'),
            'redemptionId', credit.redemption, 'rewardTitle', redemption.title, 'grantedBy', adult.name,
            'minutes', seconds / 60, 'seconds', seconds, 'usedSeconds', used,
            'createdAt', strftime('%FT%TZ', credit.created, 'unixepoch'))) AS json
         FROM credit LEFT JOIN redemption ON redemption.id = credit.redemption LEFT JOIN adult ON adult.id = credit.adult
         WHERE credit.child = ?1->>'child' AND screen = 'tv' AND closed = 0 AND used < seconds
         ORDER BY credit.created, credit.rowid",
        json!({"child": child}),
    )
}

/// Sessions that are over, newest first: these, or the last ones.
fn ended(look: &Look, only: Option<&[Uuid]>) -> Result<Vec<TvSession>, Fault> {
    look.rows(
        "SELECT json_object('id', session.id, 'tvId', tv.id, 'tvName', tv.name,
            'watcher', iif(session.child IS NULL, 'parents', 'child'), 'childId', session.child, 'childName', child.name,
            'startedAt', strftime('%FT%TZ', started, 'unixepoch'), 'endedAt', strftime('%FT%TZ', ended, 'unixepoch'),
            'endReason', why, 'endsAt', NULL, 'secondsRemaining', NULL, 'endsWithHours', json('false'),
            'watchedSeconds', ended - started) AS json
         FROM tv_session AS session JOIN tv ON tv.id = session.tv LEFT JOIN child ON child.id = session.child
         WHERE ended IS NOT NULL AND (?1->>'only' IS NULL OR session.id IN (SELECT value FROM json_each(?1->'only')))
         ORDER BY started DESC, session.rowid DESC LIMIT ?1->>'limit'",
        json!({"only": only, "limit": SHOWN}),
    )
}

/// Who opened which TV, newest first.
fn openings(look: &Look) -> Result<Vec<TvOpening>, Fault> {
    look.rows(
        "SELECT json_object('id', opening.id, 'at', strftime('%FT%TZ', at, 'unixepoch'), 'action', action,
            'tvId', tv.id, 'tvName', tv.name, 'until', strftime('%FT%TZ', until, 'unixepoch'), 'byName', adult.name,
            'viaAssistant', json(iif(assistant, 'true', 'false')), 'endedSessionId', session) AS json
         FROM tv_opening AS opening JOIN tv ON tv.id = opening.tv LEFT JOIN adult ON adult.id = opening.adult
         ORDER BY at DESC, opening.rowid DESC LIMIT ?1->>'limit'",
        json!({"limit": SHOWN}),
    )
}
