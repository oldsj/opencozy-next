//! What the house asks and reports. Its router asks every few seconds which TVs may be online, and keeps the
//! others off. It says which ones try anyway, and the smart-home system says when one is turned on or off.
//! Both know a TV by its key and nothing else. The router also asks whose games it may let through. It can hear
//! the same over one open connection (`line.rs`).
use super::{
    credentials::Caller,
    jobs::Kind,
    people,
    push::{self, What},
    screen_time,
    tvs::{self, Row, State},
    work::{Change, Look},
};
use crate::{
    answer::{Answer, ok},
    fault::{Fault, refused},
};
use api::types::{
    GetGamesAllowancesAnswer, GetGamesAllowancesAnswerAllowancesItem, TvAllowance, TvAllowances,
    TvAttempt, TvAttemptResult, TvAttemptResultState, TvAttemptResults, TvPowerReport,
    TvPowerResult, TvPromptSource,
};
use rules::{
    HOUSE_SECONDS, Moment,
    tv::{Power, Tv},
};
use serde_json::json;

/// The house asks about every five seconds. It is noted this often, so that most questions write nothing.
/// `rules::tv` counts it as silent after a minute.
const NOTE_EVERY_S: i64 = 10;
/// When the parents hear that it is silent. Its last answer has run out by then.
const LOST_AFTER_S: i64 = HOUSE_SECONDS;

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
/// How long an "off" from before a session doesn't end it: it may have been on its way while somebody turned
/// the TV on. The house repeats a TV's state every five minutes, so if it still says so later, the TV was
/// never on, and a child shouldn't pay for more.
const LATE_OFF_S: i64 = 10 * 60;

/// Which TVs may be online, and for how long.
pub fn allowances(change: &Change) -> Result<Answer, Fault> {
    ok(&TvAllowances {
        server_time: change.time()?,
        allowances: tvs_asked(change)?,
    })
}

/// The same for the house that asks. Reading, but it notes that the house asked: that keeps a child's
/// session going.
pub fn tvs_asked(change: &Change) -> Result<Vec<TvAllowance>, Fault> {
    let mut state = State::load(change, None)?;
    let noted = state.tvs.house_asked;
    let allowed = answer(&mut state, change)?;
    if noted.is_some_and(|at| change.now.at - at < NOTE_EVERY_S) {
        state.tvs.house_asked = noted;
    } else {
        in_touch(change)?;
    }
    state.save(change, TvPromptSource::Router)?;
    Ok(allowed)
}

/// What the house would hear if it asked now. Nobody did, so nothing is stored.
pub fn tvs_now(look: &Look) -> Result<Vec<TvAllowance>, Fault> {
    answer(&mut State::load(look, None)?, look)
}

fn answer(state: &mut State, look: &Look) -> Result<Vec<TvAllowance>, Fault> {
    let allowed = state.tvs.house_answer(look.now).into_iter();
    allowed
        .map(|one| {
            Ok(TvAllowance {
                key: state.one(one.tv)?.0.key(),
                seconds_remaining: one.seconds,
            })
        })
        .collect()
}

/// Which children have iPad time running, and for how long the house may let their games through.
pub fn games(look: &Look, caller: &Caller) -> Result<Answer, Fault> {
    ok(&GetGamesAllowancesAnswer {
        server_time: look.time()?,
        allowances: games_now(look, caller)?,
    })
}

pub fn games_now(
    look: &Look,
    caller: &Caller,
) -> Result<Vec<GetGamesAllowancesAnswerAllowancesItem>, Fault> {
    let mut allowances = Vec::new();
    for child in people::children(look, None)? {
        if child.archived || !caller.may_act_for(child.id) {
            continue;
        }
        let seconds = screen_time::load(look, child.id, None)?.games_seconds(look.now);
        if seconds > 0 {
            allowances.push(GetGamesAllowancesAnswerAllowancesItem {
                child_id: child.id,
                seconds_remaining: seconds,
            });
        }
    }
    Ok(allowances)
}

/// The house has asked: `watch` looks after it from now on, and parents who heard that it was silent
/// hear that it is back.
fn in_touch(change: &Change) -> Result<(), Fault> {
    let watched: Option<bool> = change.one(
        "SELECT 'true' AS json FROM job WHERE kind = 'watch_house'",
        json!({}),
    )?;
    if watched.is_none() {
        change.later(Kind::WatchHouse, "", change.now.at + LOST_AFTER_S)?;
    }
    let told: Vec<bool> = change.returning(
        "UPDATE house SET told = 0 WHERE told = 1 RETURNING 'true' AS json",
        json!({}),
    )?;
    if told.is_empty() {
        return Ok(());
    }
    push::parents(change, What::HouseBack)
}

/// A job. While the house asks, it only puts itself off. Once the house is silent it tells the parents and
/// is done, until the house asks again.
pub fn watch(change: &Change) -> Result<(), Fault> {
    let asked: Option<i64> =
        change.one("SELECT CAST(asked AS TEXT) AS json FROM house", json!({}))?;
    let Some(asked) = asked else {
        return Ok(());
    };
    let lost = Moment(asked) + LOST_AFTER_S;
    if change.now.at < lost {
        return change.later(Kind::WatchHouse, "", lost);
    }
    // Without a key it can't ask, and whoever removed that knows.
    let told: Vec<bool> = change.returning(
        "UPDATE house SET told = 1 WHERE told = 0 AND EXISTS (
            SELECT 1 FROM credential, json_each(scopes) WHERE kind = 'service' AND value = 'tv:gate')
         RETURNING 'true' AS json",
        json!({}),
    )?;
    if told.is_empty() {
        return Ok(());
    }
    push::parents(change, What::HouseSilent)
}

/// The smart-home system says what a TV does now.
pub fn power(change: &Change, report: &TvPowerReport) -> Result<Answer, Fault> {
    let mut state = State::load(change, None)?;
    let unknown = || refused(404, "unknown_tv", "No TV has this key.");
    let (row, tv) = by_key(&state, &report.key).ok_or_else(unknown)?;
    let id = row.id;
    // If the house's clock is ahead, what it says later would look old.
    let since = report
        .last_changed
        .map(|at| Moment(at.as_second()).min(change.now.at));
    if let Some(power) = meaning(&report.state, since, change.now.at)
        && !since.is_some_and(|since| is_late(row, tv, power, since, change.now.at))
    {
        if let Some(since) = since {
            change.run(
                "UPDATE tv SET reported = ?1->>'since' WHERE id = ?1->>'id' AND reported IS NOT ?1->>'since'",
                json!({"id": id, "since": since.0}),
            )?;
        }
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

/// Whether a report is about a time that is over: the house has said something newer, or it is an "off" from
/// before a session that has just started.
fn is_late(row: &Row, tv: &Tv, power: Power, since: Moment, now: Moment) -> bool {
    row.reported.is_some_and(|newest| since.0 < newest)
        || power == Power::Off
            && tv.session.as_ref().is_some_and(|session| {
                since < session.started && now - session.started < LATE_OFF_S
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
