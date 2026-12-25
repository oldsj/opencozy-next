//! What the house asks and reports about its TVs. Its router asks every few seconds which of them may be
//! online, and keeps the others off. It says which ones try anyway, and the smart-home system says when one
//! is turned on or off. Both know a TV by its key and nothing else.
use super::{
    tvs::{self, Row, State},
    work::Change,
};
use crate::{
    answer::{Answer, ok},
    fault::{Fault, refused},
};
use api::types::{
    TvAllowance, TvAllowances, TvAttempt, TvAttemptResult, TvAttemptResultState, TvAttemptResults,
    TvPowerReport, TvPowerResult, TvPromptSource,
};
use rules::{
    Moment,
    tv::{Power, Tv},
};
use serde_json::json;

/// The house asks about every five seconds. It is noted this often, so that most questions write nothing.
/// `rules::tv` counts it as silent after a minute.
const NOTE_EVERY_S: i64 = 10;

/// How long a TV whose power nobody reports has to keep trying before it counts as turned on.
const TRIES_S: i64 = 3 * 60;
/// The longest pause between two tries of the same run.
const PAUSE_S: i64 = 150;
/// A try that is older than this says nothing about now.
const OLD_TRY_S: i64 = 3 * 60;
/// How long nobody is asked after "Not now" or the end of a session, unless the TV is turned on again.
const QUIET_S: i64 = 30 * 60;
/// How long "idle" or "paused" still means that a TV is on. A streaming box can stay like that with a
/// dark screen.
const IDLE_S: i64 = 15 * 60;

/// Which TVs may be online, and for how long. Reading, but it notes that the house asked: that keeps a
/// child's session going.
pub fn allowances(change: &Change) -> Result<Answer, Fault> {
    let mut state = State::load(change, None)?;
    let noted = state.tvs.house_asked;
    let allowed = state.tvs.house_answer(change.now);
    if noted.is_some_and(|at| change.now.at - at < NOTE_EVERY_S) {
        state.tvs.house_asked = noted;
    }
    state.save(change, TvPromptSource::Router)?;
    let mut allowances = Vec::new();
    for one in allowed {
        allowances.push(TvAllowance {
            key: state.one(one.tv)?.0.key(),
            seconds_remaining: one.seconds,
        });
    }
    ok(&TvAllowances {
        server_time: change.time()?,
        allowances,
    })
}

/// The smart-home system says what a TV does now.
pub fn power(change: &Change, report: &TvPowerReport) -> Result<Answer, Fault> {
    let mut state = State::load(change, None)?;
    let unknown = || refused(404, "unknown_tv", "No TV has this key.");
    let id = by_key(&state, &report.key).ok_or_else(unknown)?.0.id;
    let since = report.last_changed.map(|at| Moment(at.as_second()));
    if let Some(power) = meaning(&report.state, since, change.now.at) {
        let question = change.new_id()?;
        state.tvs.report_power(id, power, question, change.now)?;
        state.save(change, TvPromptSource::HomeAssistant)?;
    }
    let (_, tv) = state.one(id)?;
    ok(&TvPowerResult {
        tv_id: tv.id,
        power: tvs::power(tv.power),
        online: online(tv, change),
        asking: tv.question.is_some(),
    })
}

/// What a media player's state says about the TV. Nothing for `unavailable` and words nobody knows.
fn meaning(state: &str, since: Option<Moment>, now: Moment) -> Option<Power> {
    match state {
        "off" | "standby" => Some(Power::Off),
        "on" | "playing" | "buffering" => Some(Power::On),
        "idle" | "paused" if since.is_some_and(|since| now - since > IDLE_S) => {
            Some(Power::Unknown)
        }
        "idle" | "paused" => Some(Power::On),
        _ => None,
    }
}

/// TVs that the router kept offline while they tried. Asks who is watching if that means that somebody
/// turned one on.
pub fn attempts(change: &Change, attempts: &[TvAttempt]) -> Result<Answer, Fault> {
    let mut state = State::load(change, None)?;
    let mut results = Vec::new();
    for attempt in attempts {
        let tried = Moment(attempt.last_seen_at.as_second()).min(change.now.at);
        let mut result = TvAttemptResultState::Unknown;
        if let Some((row, tv)) = by_key(&state, &attempt.key) {
            let id = row.id;
            result = tries(change, &state, row, tv, tried)?;
            if result == TvAttemptResultState::Requested {
                state.tvs.ask(id, change.new_id()?, change.now)?;
            }
        }
        results.push(TvAttemptResult {
            key: attempt.key.clone(),
            state: result,
        });
    }
    state.save(change, TvPromptSource::Router)?;
    ok(&TvAttemptResults {
        server_time: change.time()?,
        results,
    })
}

/// Notes that it tried, and says what that means.
fn tries(
    change: &Change,
    state: &State,
    row: &Row,
    tv: &Tv,
    tried: Moment,
) -> Result<TvAttemptResultState, Fault> {
    let run = row.tries_from.zip(row.tried);
    let (from, last) = match run {
        Some((from, last)) if tried.0 - last <= PAUSE_S => (from, last.max(tried.0)),
        _ => (tried.0, tried.0),
    };
    change.run(
        "UPDATE tv SET tries_from = ?1->>'from', tried = ?1->>'last' WHERE id = ?1->>'id'",
        json!({"id": row.id, "from": from, "last": last}),
    )?;

    let now = change.now.at;
    let turned_on = match tv.power {
        Power::On => true,
        Power::Off => false,
        Power::Unknown => last - from >= TRIES_S,
    };
    // A session that `load` has just ended isn't in the row yet.
    let over = state.tvs.ended.iter().filter(|one| one.tv == row.id);
    let quiet = over.map(|one| one.at.0).max().max(row.quiet_from);
    let again = tv.power == Power::On && row.power_at > quiet;
    let quiet = quiet.is_some_and(|quiet| now.0 - quiet < QUIET_S) && !again;
    Ok(if online(tv, change) {
        TvAttemptResultState::Open
    } else if tv.question.is_some() {
        TvAttemptResultState::Pending
    } else if now - tried > OLD_TRY_S || !turned_on || quiet {
        TvAttemptResultState::Suppressed
    } else {
        TvAttemptResultState::Requested
    })
}

fn by_key<'a>(state: &'a State, key: &str) -> Option<(&'a Row, &'a Tv)> {
    state.all().find(|(row, _)| row.key() == key)
}

fn online(tv: &Tv, change: &Change) -> bool {
    tv.session.is_some() || tv.closes(change.now.at, &change.now.zone).is_some()
}
