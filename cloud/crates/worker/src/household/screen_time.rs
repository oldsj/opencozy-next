//! A child's iPad time: what is banked, what runs until when, and asking for more. The rules decide
//! (`rules::ipad`). The bank itself is in `bank.rs`.
//!
//! An iPad stays open until the time it was last told, also without internet. So time that a parent ends
//! early goes back to the bank only once no device is open for it any more (`told`, `settle`).
use super::{
    bank,
    credentials::Caller,
    devices, house,
    inbox::Decision,
    live::Topic,
    people,
    push::{self, ForChild, What},
    tvs, wakes, web_filter,
    work::{Change, Look, timestamp},
};
use crate::{
    answer::{Answer, created, nothing, ok},
    fault::{Fault, must, not_found, refuse},
};
use api::{
    access::Kind,
    requests::{ScreentimeChange, ScreentimeRead},
    types::{
        self, AnswerInboxItemAnswer, AnswerInboxItemAnswerState, Credit, DecisionState, EndResult,
        EndResultScope, EndScreenTimeBody, EndScreenTimeBodyScope, Ending,
        ForfeitScreenTimeCreditAnswer, GrantScreenTimeBody, HistoryEntry, HoursNow, InboxItem,
        RecordScreenTimeEventsAnswer, RecordScreenTimeEventsBody, ScreenTime, Spend, SpendResult,
        Target, TimeChoice, TimeRequestState, Window,
    },
};
use rules::{
    Asked, Moment, Refusal,
    bank::Bank,
    day,
    ipad::{Answered, Choice, End, Ipad, Rest, Started, TimeRequest, Unlock},
    rewards::Screen,
};
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

/// How long a parent's answer stays on the child's page.
const ANSWER_SHOWN_S: i64 = 60 * 60;
/// The most credits that a page shows, and events.
const SHOWN: usize = 200;

pub const STEPS: &[&str] = &["
    -- A time in which the child's devices are open. Its seconds are used from its credit already.
    CREATE TABLE unlock (
        id TEXT PRIMARY KEY,
        child TEXT NOT NULL REFERENCES child (id),
        credit TEXT NOT NULL REFERENCES credit (id),
        starts INTEGER NOT NULL,
        ends INTEGER NOT NULL CHECK (ends >= starts),
        ending TEXT CHECK (ending IN ('put_back', 'gone')) -- a parent ended it early, and wants this with the rest
    ) STRICT;
    CREATE INDEX unlock_child ON unlock (child, ends);

    -- Until when a device may be open for a child, whatever happens to it: the latest time it was told. The
    -- device needn't be there any more, because one that was removed while offline stays open too.
    CREATE TABLE told (
        device TEXT NOT NULL,
        child TEXT NOT NULL REFERENCES child (id),
        until INTEGER NOT NULL,
        PRIMARY KEY (device, child)
    ) STRICT;

    -- A child asked for more time.
    CREATE TABLE time_request (
        id TEXT PRIMARY KEY,
        child TEXT NOT NULL REFERENCES child (id),
        asked INTEGER NOT NULL, -- the last time
        answered INTEGER,
        choice TEXT CHECK (choice IN ('30min', '1h', 'all_day', 'no')),
        until INTEGER, -- when the time given ends
        credit TEXT UNIQUE REFERENCES credit (id), -- the time given
        adult TEXT REFERENCES adult (id),
        CHECK ((answered IS NULL) = (choice IS NULL))
    ) STRICT;
    CREATE INDEX time_request_child ON time_request (child);
    CREATE UNIQUE INDEX time_request_waiting ON time_request (child) WHERE answered IS NULL;

    -- What a child did on the locked device.
    CREATE TABLE lock_event (
        id TEXT PRIMARY KEY, -- from the device
        child TEXT NOT NULL REFERENCES child (id),
        kind TEXT NOT NULL CHECK (kind IN ('one_more_minute')),
        device TEXT NOT NULL, -- its name then
        at INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX lock_event_child ON lock_event (child, at);
"];

pub fn read(look: &Look, caller: &Caller, wanted: ScreentimeRead) -> Result<Answer, Fault> {
    match wanted {
        ScreentimeRead::GetScreenTime { child_id } => ok(&shown(look, child_id)?),
        ScreentimeRead::GetWebFilter => ok(&web_filter::lists(look)?),
        ScreentimeRead::GetGamesAllowances => house::games(look, caller),
    }
}

/// The same for a child's device, which goes by the answer from then on, with or without us. So what it is
/// told is stored.
pub fn read_as_device(
    change: &Change,
    caller: &Caller,
    wanted: ScreentimeRead,
) -> Result<Answer, Fault> {
    let ScreentimeRead::GetScreenTime { child_id } = wanted else {
        return Err(not_found());
    };
    // A device that hears that it is another child's locks before it asks for that child's time.
    let before: Vec<Uuid> = change.returning(
        "DELETE FROM told WHERE device = ?1->>'device' AND child <> ?1->>'child' RETURNING json_quote(child) AS json",
        json!({"device": caller.id, "child": child_id}),
    )?;
    for child in before {
        locked(change, None, child)?;
    }
    let shown = shown(change, child_id)?;
    tell(change, caller, &shown)?;
    ok(&shown)
}

pub fn change(change: &Change, caller: &Caller, wanted: ScreentimeChange) -> Result<Answer, Fault> {
    let now = change.now;
    match wanted {
        ScreentimeChange::SpendScreenTime { child_id, body } => {
            let started = changed(change, caller, child_id, |ipad| {
                Ok(ipad.start(body.minutes * 60, caller.by(), now, ids(change)?)?)
            })?;
            let screen_time = shown(change, child_id)?;
            tell(change, caller, &screen_time)?;
            ok(&spent(Some(started), screen_time)?)
        }
        ScreentimeChange::GrantScreenTime { child_id, body } => {
            grant(change, caller, child_id, &body)
        }
        ScreentimeChange::EndScreenTime { child_id, body } => end(change, caller, child_id, &body),
        ScreentimeChange::ForfeitScreenTimeCredit {
            child_id,
            credit_id,
            ..
        } => {
            let forfeited_seconds =
                with_bank(change, Some(caller), child_id, credit_id, None, |bank| {
                    Ok(bank.take_back(credit_id)?)
                })?;
            ok(&ForfeitScreenTimeCreditAnswer {
                forfeited_seconds,
                screen_time: shown(change, child_id)?,
            })
        }
        ScreentimeChange::SetAllowedHours { child_id, body } => {
            people::live_child(change, child_id)?;
            bank::set_hours(change, child_id, body.allowed_hours.as_ref())?;
            news(change, Some(caller), child_id)?;
            ok(&shown(change, child_id)?)
        }
        ScreentimeChange::AskForTime { child_id, .. } => ask(change, caller, child_id),
        ScreentimeChange::RecordScreenTimeEvents { body } => events(change, caller, body),
        ScreentimeChange::ConfirmScreenTimeLocked { body } => {
            let child = caller.child()?;
            // From this window on it is no longer open. A window that isn't ending, or over, says nothing.
            change.run(
                "UPDATE told SET until = min(until, (SELECT starts FROM unlock WHERE id = ?1->>'window'))
                 WHERE device = ?1->>'device' AND child = ?1->>'child' AND EXISTS (SELECT 1 FROM unlock
                    WHERE id = ?1->>'window' AND child = ?1->>'child' AND ending IS NOT NULL AND ends > ?1->>'now')",
                json!({"device": caller.id, "child": child, "window": body.window, "now": now.at.0}),
            )?;
            locked(change, Some(caller), child)?;
            nothing()
        }
        ScreentimeChange::SetWebFilter { body } => web_filter::set(change, &body),
    }
}

/// Runs `work` on a child's iPad time and stores what it did.
fn changed<T>(
    change: &Change,
    caller: &Caller,
    child: Uuid,
    work: impl FnOnce(&mut Ipad) -> Result<T, Fault>,
) -> Result<T, Fault> {
    people::live_child(change, child)?;
    let mut ipad = load(change, child, None)?;
    let done = work(&mut ipad)?;
    save(change, caller.adult, child, &ipad)?;
    news(change, Some(caller), child)?;
    Ok(done)
}

/// The same for the bank alone: banking time, or closing this credit. That has to wait while some of its time
/// may still come back. `caller` is `None` when it comes from another area, such as a reward.
pub fn with_bank<T>(
    change: &Change,
    caller: Option<&Caller>,
    child: Uuid,
    credit: Uuid,
    by: Option<Uuid>,
    work: impl FnOnce(&mut Bank) -> Result<T, Fault>,
) -> Result<T, Fault> {
    // An archived child's rewards can still be canceled.
    let mut ipad = load(change, child, Some(credit))?;
    let done = work(ipad.bank_to_close(credit, change.now)?)?;
    save(change, by, child, &ipad)?;
    news(change, caller, child)?;
    Ok(done)
}

/// Tells the screens and the child's devices. The device that asks has the answer.
fn news(change: &Change, caller: Option<&Caller>, child: Uuid) -> Result<(), Fault> {
    change.tell(Topic::Today, Some(child));
    for device in devices::of_child(change, child)? {
        if caller.is_none_or(|caller| caller.id != device) {
            push::device(change, device)?;
        }
    }
    Ok(())
}

/// Without the time that is over. `credit`: one that the rules need though nothing may be left of it.
pub fn load(look: &Look, child: Uuid, credit: Option<Uuid>) -> Result<Ipad, Fault> {
    #[derive(Deserialize)]
    struct Row {
        id: Uuid,
        credit: Uuid,
        starts: i64,
        ends: i64,
        ending: Option<String>,
    }
    let rows: Vec<Row> = look.rows(
        "SELECT json_object('id', id, 'credit', credit, 'starts', starts, 'ends', ends, 'ending', ending) AS json
         FROM unlock WHERE child = ?1->>'child' AND ends > ?1->>'now' AND ends > starts ORDER BY starts, rowid",
        json!({"child": child, "now": look.now.at.0}),
    )?;
    let window = |row: Row| Unlock {
        id: row.id,
        credit: row.credit,
        starts: Moment(row.starts),
        ends: Moment(row.ends),
        ending: row.ending.map(|rest| match rest.as_str() {
            "put_back" => Rest::PutBack,
            _ => Rest::Gone,
        }),
    };
    let windows: Vec<_> = rows.into_iter().map(window).collect();
    let credits: Vec<_> = windows.iter().map(|w| w.credit).chain(credit).collect();
    Ok(Ipad {
        hours: bank::hours(look, child)?,
        bank: bank::load(look, child, Screen::Ipad, &credits)?,
        windows,
    })
}

fn save(change: &Change, by: Option<Uuid>, child: Uuid, ipad: &Ipad) -> Result<(), Fault> {
    bank::save(change, child, Screen::Ipad, &ipad.bank, by)?;
    for window in &ipad.windows {
        let ending = window.ending.map(|rest| match rest {
            Rest::PutBack => "put_back",
            Rest::Gone => "gone",
        });
        change.run(
            "INSERT INTO unlock (id, child, credit, starts, ends, ending)
             VALUES (?1->>'id', ?1->>'child', ?1->>'credit', ?1->>'starts', ?1->>'ends', ?1->>'ending')
             ON CONFLICT (id) DO UPDATE SET ends = excluded.ends, ending = excluded.ending
                WHERE ends <> excluded.ends OR ending IS NOT excluded.ending",
            json!({
                "id": window.id, "child": child, "credit": window.credit, "starts": window.starts.0,
                "ends": window.ends.0, "ending": ending,
            }),
        )?;
    }
    wakes::at_end(change, child, next_end(change, ipad))
}

/// IDs for new windows. The rules want as many as there are credits to take from.
fn ids(change: &Change) -> Result<impl FnMut() -> Uuid, Fault> {
    let first = change.new_id()?;
    let mut number = 0_u32;
    Ok(move || {
        number += 1;
        Uuid::new_v5(&first, &number.to_be_bytes())
    })
}

/// Stores until when this device is open now, if it is one.
fn tell(change: &Change, caller: &Caller, shown: &ScreenTime) -> Result<(), Fault> {
    let Some(until) = shown.unlocked_until.filter(|_| caller.kind == Kind::Device) else {
        return Ok(());
    };
    change.run(
        "INSERT INTO told (device, child, until) VALUES (?1->>'device', ?1->>'child', ?1->>'until')
         ON CONFLICT DO UPDATE SET until = excluded.until WHERE excluded.until > until",
        json!({"device": caller.id, "child": shown.child_id, "until": until.as_second()}),
    )
}

/// Ends what is ending and what no device is open for any more. Only this puts time back into the bank.
fn settle(look: &Look, child: Uuid, ipad: &mut Ipad) -> Result<bool, Fault> {
    let open: Option<i64> = look.one(
        "SELECT CAST(coalesce(max(until), 0) AS TEXT) AS json FROM told WHERE child = ?1->>'child'",
        json!({"child": child}),
    )?;
    let (open, now) = (Moment(must(open)?), look.now);
    // A device that is open until this window starts, and no longer, is not open for it.
    let closed = |w: &&Unlock| w.ending.is_some() && open <= w.starts.max(now.at);
    let Some(first) = ipad.windows.iter().find(closed).map(|w| w.id) else {
        return Ok(false);
    };
    ipad.locked(first, now)?;
    Ok(true)
}

/// A device isn't open for this child any more.
fn locked(change: &Change, caller: Option<&Caller>, child: Uuid) -> Result<(), Fault> {
    let mut ipad = load(change, child, None)?;
    if settle(change, child, &mut ipad)? {
        save(change, None, child, &ipad)?;
        news(change, caller, child)?;
    }
    Ok(())
}

/// Until when this child's time is still ending after a parent ended it, because a device hasn't said that it
/// locked. `None` when there is nothing to wait for.
#[allow(dead_code, reason = "notifications wake the device again until then")]
pub fn ending(look: &Look, child: Uuid) -> Result<Option<Moment>, Fault> {
    let waiting = load(look, child, None)?.waiting(look.now);
    Ok(waiting.map(|waiting| waiting.until))
}

/// When this child's iPad time is over next: the end of what runs, and then of what a parent ended and still runs
/// on a device.
fn next_end(look: &Look, ipad: &Ipad) -> Option<Moment> {
    let ending = || ipad.waiting(look.now).map(|waiting| waiting.until);
    ipad.unlocked_until(look.now).or_else(ending)
}

/// The same, as it is stored.
pub fn over_next(look: &Look, child: Uuid) -> Result<Option<Moment>, Fault> {
    Ok(next_end(look, &load(look, child, None)?))
}

/// Until when this child's devices may be open, also for time that a parent ended and that still runs on one.
pub fn open_until(look: &Look, child: Uuid) -> Result<Option<Moment>, Fault> {
    let ipad = load(look, child, None)?;
    let ending = ipad.waiting(look.now).map(|waiting| waiting.until);
    Ok(ipad.unlocked_until(look.now).max(ending))
}

fn grant(
    change: &Change,
    caller: &Caller,
    child: Uuid,
    wanted: &GrantScreenTimeBody,
) -> Result<Answer, Fault> {
    let (credit, seconds) = (change.new_id()?, wanted.minutes * 60);
    if wanted.target == Some(Target::Tv) {
        if wanted.start_now {
            let words = "TV time starts when the child watches a TV, not now.";
            return refuse(422, "start_now_tv", words);
        }
        people::live_child(change, child)?;
        let give = |bank: &mut Bank| Ok(bank.add(credit, None, seconds)?);
        bank::changed(change, child, Screen::Tv, credit, caller.adult, give)?;
        return ok(&SpendResult {
            tv: Some(tvs::of_child(change, child)?),
            ..spent(None, shown(change, child)?)?
        });
    }
    let started = changed(change, caller, child, |ipad| {
        if wanted.start_now {
            let started = ipad.give_and_start(credit, seconds, change.now, ids(change)?)?;
            return Ok(Some(started));
        }
        ipad.bank.add(credit, None, seconds)?;
        Ok(None)
    })?;
    ok(&spent(started, shown(change, child)?)?)
}

fn spent(started: Option<Started>, screen_time: ScreenTime) -> Result<SpendResult, Fault> {
    let spend = |started: Started| {
        Ok::<_, Fault>(Spend {
            clipped: started.cut_short,
            ends_at: timestamp(started.ends)?,
            seconds: started.ends - started.starts,
            starts_at: timestamp(started.starts)?,
        })
    };
    Ok(SpendResult {
        screen_time,
        spend: started.map(spend).transpose()?,
        tv: None,
    })
}

fn end(
    change: &Change,
    caller: &Caller,
    child: Uuid,
    wanted: &EndScreenTimeBody,
) -> Result<Answer, Fault> {
    let now = change.now;
    let (what, scope) = match wanted.scope {
        EndScreenTimeBodyScope::Now => (End::Now, EndResultScope::Now),
        EndScreenTimeBodyScope::Queued => (End::Queued, EndResultScope::Queued),
    };
    let (windows, cut, back, kept, ran) = changed(change, caller, child, |ipad| {
        // Also when another parent has ended it and the iPad hasn't locked yet.
        let runs = |w: &Unlock| w.starts <= now.at && w.ends > now.at;
        let ran = ipad.windows.iter().any(runs);
        let back = ipad.end_early(what, wanted.refund, now)?.put_back;
        let ending = ipad.windows.iter().filter(|w| w.ending.is_some());
        let unused: Vec<_> = ending.map(|w| w.ends - w.starts.max(now.at)).collect();
        settle(change, child, ipad)?;
        let kept = ipad.unlocked_until(now);
        Ok((unused.len(), unused.iter().sum::<i64>(), back, kept, ran))
    })?;
    wakes::begin(change, child)?;
    let news = match what {
        End::Now if ran => ForChild::TimeOver,
        End::Now | End::Queued => ForChild::LaterTimeOver,
    };
    push::child(change, child, news)?;
    ok(&EndResult {
        cut_seconds: cut,
        ended_at: (what == End::Now).then(|| change.time()).transpose()?,
        forfeited_seconds: cut - back,
        kept_until: kept.map(timestamp).transpose()?,
        refunded_seconds: back,
        scope,
        screen_time: shown(change, child)?,
        windows: must(windows.try_into().ok())?,
    })
}

/// Whether some of it runs, or is still ending.
pub fn runs(look: &Look, child: Uuid) -> Result<bool, Fault> {
    let ipad = load(look, child, None)?;
    Ok(ipad.unlocked_until(look.now).is_some() || ipad.waiting(look.now).is_some())
}

/// The seconds that have left the bank and aren't used up.
pub fn started(look: &Look, child: Uuid) -> Result<i64, Fault> {
    Ok(load(look, child, None)?.started(look.now))
}

/// A child's iPad time now, as everybody sees it.
fn shown(look: &Look, child: Uuid) -> Result<ScreenTime, Fault> {
    let now = look.now;
    let ipad = load(look, child, None)?;
    let ending = ipad.waiting(now).map(|waiting| {
        Ok::<_, Fault>(Ending {
            refund_seconds: waiting.put_back,
            until: timestamp(waiting.until)?,
            window: waiting.window,
        })
    });
    let hours_now = ipad.hours.map(|hours| {
        let (closes, opens) = match hours.status(now) {
            day::HoursNow::Open { closes } => (Some(closes), None),
            day::HoursNow::Closed { opens } => (None, Some(opens)),
        };
        Ok::<_, Fault>(HoursNow {
            closes_at: closes.map(timestamp).transpose()?,
            open: closes.is_some(),
            opens_at: opens.map(timestamp).transpose()?,
        })
    });
    let windows = ipad.windows.iter().map(|window| {
        Ok::<_, Fault>(Window {
            ends_at: timestamp(window.ends)?,
            id: window.id,
            starts_at: timestamp(window.starts)?,
        })
    });
    let request = latest(look, child)?.filter(|request| {
        let answered = request.answer.map(|answer| answer.at);
        answered.is_none_or(|at| now.at - at < ANSWER_SHOWN_S)
    });
    Ok(ScreenTime {
        allowed_hours: bank::allowed_hours(look, child)?,
        banked_seconds: ipad.bank.left(),
        child_id: child,
        credits: credits(look, child)?,
        ending: ending.transpose()?,
        hours_now: hours_now.transpose()?,
        server_time: look.time()?,
        time_request: request.as_ref().map(asked_for).transpose()?,
        unlocked_until: ipad.unlocked_until(now).map(timestamp).transpose()?,
        web_filter: web_filter::lists(look)?,
        windows: windows.collect::<Result<_, _>>()?,
    })
}

/// Time with some left, oldest first.
fn credits(look: &Look, child: Uuid) -> Result<Vec<Credit>, Fault> {
    look.rows(
        // The patch leaves out what is null, as the contract does.
        "SELECT json_patch('{}', json_object('id', credit.id, 'source', CASE WHEN credit.redemption IS NOT NULL
                THEN 'redemption' WHEN time_request.id IS NOT NULL THEN 'time_request' ELSE 'grant' END,
            'redemptionId', credit.redemption, 'rewardTitle', redemption.title, 'grantedBy', adult.name,
            'minutes', seconds / 60, 'seconds', seconds, 'usedSeconds', used,
            'createdAt', strftime('%FT%TZ', credit.created, 'unixepoch'))) AS json
         FROM credit LEFT JOIN redemption ON redemption.id = credit.redemption
            LEFT JOIN adult ON adult.id = credit.adult
            LEFT JOIN time_request ON time_request.credit = credit.id
         WHERE credit.child = ?1->>'child' AND screen = 'ipad' AND closed = 0 AND used < seconds
         ORDER BY credit.created, credit.rowid LIMIT ?1->>'limit'",
        json!({"child": child, "limit": SHOWN}),
    )
}

/// This request, or a child's latest, and whose it is.
fn request(
    look: &Look,
    child: Option<Uuid>,
    only: Option<Uuid>,
) -> Result<Option<(Uuid, TimeRequest)>, Fault> {
    #[derive(Deserialize)]
    struct Row {
        id: Uuid,
        child: Uuid,
        asked: i64,
        answered: Option<i64>,
        choice: Option<TimeChoice>,
        until: Option<i64>,
    }
    let row: Option<Row> = look.one(
        "SELECT json_object('id', id, 'child', child, 'asked', asked, 'answered', answered, 'choice', choice,
            'until', until) AS json
         FROM time_request WHERE child = coalesce(?1->>'child', child) AND id = coalesce(?1->>'only', id)
         ORDER BY rowid DESC LIMIT 1",
        json!({"child": child, "only": only}),
    )?;
    let request = |row: Row| {
        let answer = row.answered.zip(row.choice).map(|(at, choice)| Answered {
            at: Moment(at),
            choice: chosen(choice),
            until: row.until.map(Moment),
        });
        let request = TimeRequest {
            id: row.id,
            asked: Moment(row.asked),
            answer,
        };
        (row.child, request)
    };
    Ok(row.map(request))
}

fn latest(look: &Look, child: Uuid) -> Result<Option<TimeRequest>, Fault> {
    Ok(request(look, Some(child), None)?.map(|(_, request)| request))
}

const fn chosen(choice: TimeChoice) -> Choice {
    match choice {
        TimeChoice::Min30 => Choice::HalfHour,
        TimeChoice::H1 => Choice::Hour,
        TimeChoice::AllDay => Choice::AllDay,
        TimeChoice::No => Choice::No,
    }
}

/// As the contract has it.
fn asked_for(request: &TimeRequest) -> Result<types::TimeRequest, Fault> {
    let choice = request.answer.map(|answer| match answer.choice {
        Choice::HalfHour => TimeChoice::Min30,
        Choice::Hour => TimeChoice::H1,
        Choice::AllDay => TimeChoice::AllDay,
        Choice::No => TimeChoice::No,
    });
    let decided = request.answer.map(|answer| timestamp(answer.at));
    let until = request.answer.and_then(|answer| answer.until);
    Ok(types::TimeRequest {
        asked_at: timestamp(request.asked)?,
        choice,
        decided_at: decided.transpose()?,
        granted_until: until.map(timestamp).transpose()?,
        id: request.id,
        state: match choice {
            None => TimeRequestState::Pending,
            Some(TimeChoice::No) => TimeRequestState::Declined,
            Some(_) => TimeRequestState::Approved,
        },
    })
}

fn ask(change: &Change, caller: &Caller, child: Uuid) -> Result<Answer, Fault> {
    people::live_child(change, child)?;
    let last = latest(change, child)?;
    let (request, asked) = TimeRequest::ask(last, change.new_id()?, change.now)?;
    if matches!(asked, Asked::New | Asked::Reminded) {
        change.run(
            "INSERT INTO time_request (id, child, asked) VALUES (?1->>'id', ?1->>'child', ?1->>'asked')
             ON CONFLICT (id) DO UPDATE SET asked = excluded.asked",
            json!({"id": request.id, "child": child, "asked": request.asked.0}),
        )?;
        push::parents(change, What::Asked(request.id))?;
        news(change, Some(caller), child)?;
    }
    let request = asked_for(&request)?;
    match asked {
        Asked::New => created(&request),
        _ => ok(&request),
    }
}

/// Who asked for more time and has no answer yet.
pub fn waiting(look: &Look) -> Result<Vec<InboxItem>, Fault> {
    look.rows(
        "SELECT json_object('id', time_request.id, 'title', 'More iPad time', 'kind', 'time_request',
            'submittedAt', strftime('%FT%TZ', asked, 'unixepoch'),
            'child', json_object('id', child.id, 'name', child.name, 'color', child.color)) AS json
         FROM time_request JOIN child ON child.id = time_request.child
         WHERE answered IS NULL AND child.archived IS NULL ORDER BY asked, time_request.rowid",
        json!({}),
    )
}

/// A parent's answer to one of them. `None` if the item isn't one.
pub fn decide(
    change: &Change,
    caller: &Caller,
    item: Uuid,
    decision: &Decision,
) -> Result<Option<Answer>, Fault> {
    let Some((child, mut request)) = self::request(change, None, Some(item))? else {
        return Ok(None);
    };
    if !caller.may_act_for(child) {
        return Err(not_found());
    }
    if request.answer.is_some() {
        return Err(Refusal::AlreadyDecided.into());
    }
    let choice = match decision {
        Decision::Time(choice) => *choice,
        Decision::No { .. } => TimeChoice::No,
        Decision::Yes => {
            let words = "Choose 30 min, 1 hour, all day or no.";
            return refuse(422, "choice_required", words);
        }
    };
    let credit = change.new_id()?;
    changed(change, caller, child, |ipad| {
        Ok(request.answer(chosen(choice), ipad, credit, change.now, ids(change)?)?)
    })?;
    let yes = choice != TimeChoice::No;
    change.run(
        "UPDATE time_request SET answered = ?1->>'now', choice = ?1->>'choice', until = ?1->>'until',
            credit = ?1->>'credit', adult = ?1->>'adult'
         WHERE id = ?1->>'id'",
        json!({
            "id": item, "now": change.now.at.0, "choice": choice, "adult": caller.adult, "credit": yes.then_some(credit),
            "until": request.answer.and_then(|answer| answer.until).map(|until| until.0),
        }),
    )?;
    let news = if yes {
        ForChild::TimeGiven
    } else {
        ForChild::TimeRefused
    };
    push::child(change, child, news)?;
    let answer = if let Decision::Time(_) = decision {
        ok(&AnswerInboxItemAnswer {
            id: item,
            state: if yes {
                AnswerInboxItemAnswerState::Approved
            } else {
                AnswerInboxItemAnswerState::Rejected
            },
            time_request: asked_for(&request)?,
        })
    } else {
        let state = DecisionState::Rejected;
        ok(&types::Decision { id: item, state })
    };
    answer.map(Some)
}

/// Until when this child's iPad time runs, if it still does.
pub fn runs_until(look: &Look, child: Uuid) -> Result<Option<Moment>, Fault> {
    Ok(load(look, child, None)?.unlocked_until(look.now))
}

fn events(
    change: &Change,
    caller: &Caller,
    wanted: RecordScreenTimeEventsBody,
) -> Result<Answer, Fault> {
    let child = caller.child()?;
    let mut recorded = Vec::new();
    for event in wanted.events {
        change.run(
            "INSERT INTO lock_event (id, child, kind, device, at) SELECT ?1->>'id', ?1->>'child', ?1->>'kind', name, ?1->>'at'
             FROM credential WHERE id = ?1->>'device' ON CONFLICT DO NOTHING",
            json!({
                "id": event.id, "child": child, "kind": event.kind, "device": caller.id,
                "at": change.now.at.0 - event.seconds_ago,
            }),
        )?;
        if !recorded.contains(&event.id) {
            recorded.push(event.id);
        }
    }
    change.tell(Topic::Today, Some(child));
    ok(&RecordScreenTimeEventsAnswer { recorded })
}

/// What the child did on the locked device, for their history: newest first.
pub fn history(look: &Look, child: Uuid) -> Result<Vec<HistoryEntry>, Fault> {
    look.rows(
        "SELECT json_object('id', id, 'at', strftime('%FT%TZ', at, 'unixepoch'), 'kind', kind,
            'title', 'Asked for one more minute', 'points', 0, 'device', device) AS json
         FROM lock_event WHERE child = ?1->>'child' ORDER BY at DESC, rowid DESC LIMIT ?1->>'limit'",
        json!({"child": child, "limit": SHOWN}),
    )
}

/// Part of the daily cleanup.
pub fn clean(change: &Change) -> Result<(), Fault> {
    change.run(
        "DELETE FROM told WHERE until < ?1->>'now'",
        json!({"now": change.now.at.0}),
    )
}
