//! Each command once: the answer to an `Idempotency-Key` is stored together with what the command
//! changed, so the same request again gets the same answer and changes nothing.
use super::{
    Asked, Household,
    credentials::Caller,
    help, jobs,
    work::{Change, Look},
};
use crate::{
    answer::Answer,
    fault::{Fault, refuse},
    runtime::hash,
};
use api::access::Rule;
use rules::Now;
use serde::Deserialize;
use serde_json::json;

pub const KEEP_S: i64 = 7 * 24 * 60 * 60;
/// The house sends these all day, each with a new key, and nothing it sent an hour ago comes again.
const SOON_OLD: &[&str] = &["reportHomeTiles", "replaceHouseEvents"];
const KEEP_SOON_OLD_S: i64 = 60 * 60;

pub const STEPS: &[&str] = &["
    CREATE TABLE command (
        key TEXT PRIMARY KEY,
        request TEXT NOT NULL, -- a hash of all that was asked, and by whom
        answer TEXT, -- none if it had a secret
        until INTEGER NOT NULL
    ) STRICT;
    CREATE INDEX command_until ON command (until);
"];

#[derive(Deserialize)]
struct Before {
    request: String,
    answer: Option<Answer>,
}

/// The answer from before, if this key had one. For whoever has to know before it asks outside.
pub fn before(
    household: &Household,
    now: &Now,
    caller: &Caller,
    asked: &Asked,
    rule: &Rule,
) -> Result<Option<Answer>, Fault> {
    let printable = |key: &&str| {
        (1..=128).contains(&key.len()) && key.bytes().all(|byte| byte.is_ascii_graphic())
    };
    let Some(key) = asked.key.as_deref().filter(printable) else {
        let words = "Send an Idempotency-Key header: 1 to 128 visible characters.";
        return refuse(400, "idempotency_key_required", words);
    };
    let request = fingerprint(caller, asked, rule);
    let before: Option<Before> = Look::new(&household.store, now).one(
        "SELECT json_object('request', request, 'answer', json(answer)) AS json
         FROM command WHERE key = ?1->>'key'",
        json!({"key": key}),
    )?;
    match before {
        Some(before) if before.request != request => {
            let words = "This Idempotency-Key was used for a different request.";
            refuse(422, "idempotency_key_reused", words)
        }
        Some(Before { answer: None, .. }) => {
            let words = "This was already done. Its secret is shown only once: revoke it and create another if it was lost.";
            refuse(409, "already_done", words)
        }
        Some(Before {
            answer: Some(mut answer),
            ..
        }) => {
            answer.replayed = true;
            if let Some(question) = answer.question {
                let again = |work: &Change| help::again(work, caller, question);
                answer.json = Some(household.change(now, again)?);
            }
            Ok(Some(answer))
        }
        None => Ok(None),
    }
}

/// Does it, unless it was done before.
pub fn once(
    household: &Household,
    now: &Now,
    caller: &Caller,
    asked: &Asked,
    rule: &Rule,
    act: impl FnOnce(&Change) -> Result<Answer, Fault>,
) -> Result<Answer, Fault> {
    if let Some(answer) = before(household, now, caller, asked, rule)? {
        return Ok(answer);
    }
    let request = fingerprint(caller, asked, rule);
    let keep = |work: &Change, answer: &Answer| {
        // A cookie is a secret too, whatever the contract says about the rest.
        let secret = (!rule.recorded && answer.code.is_none()) || answer.cookie.is_some();
        // What was said to the AI service is kept in one place, sealed, and gone after a day.
        let answer = (!secret).then(|| Answer {
            json: answer.json.clone().filter(|_| answer.question.is_none()),
            ..answer.clone()
        });
        let soon_old = SOON_OLD.contains(&rule.id);
        if soon_old {
            clean(work)?; // or a whole day of them would pile up
        }
        let until = now.at
            + match answer.as_ref().and_then(|answer| answer.question) {
                Some(_) => help::KEEP_S,
                None if soon_old => KEEP_SOON_OLD_S,
                None => KEEP_S,
            };
        work.run(
            "INSERT INTO command (key, request, answer, until)
             VALUES (?1->>'key', ?1->>'request', ?1->'answer', ?1->>'until')",
            json!({"key": asked.key, "request": request, "answer": answer, "until": until.0}),
        )?;
        jobs::clean_up_daily(work)
    };
    let done = household.change(now, |work| {
        let answer = act(work)?;
        keep(work, &answer)?;
        Ok(answer)
    });
    match done {
        // A final no. Whoever asks again must not get a yes that nobody is waiting for any more.
        Err(Fault::Refused(no)) if matches!(no.status, 404 | 409) => {
            let answer = Answer::from(Fault::Refused(no));
            household.change(now, |work| keep(work, &answer))?;
            Ok(answer)
        }
        done => done,
    }
}

fn fingerprint(caller: &Caller, asked: &Asked, rule: &Rule) -> String {
    let all = json!([
        caller.same_as_before(),
        rule.id,
        asked.path,
        asked.query,
        asked.body
    ]);
    hash(all.to_string())
}

/// Part of the daily cleanup, and of each report from the house.
pub fn clean(change: &Change) -> Result<(), Fault> {
    change.run(
        "DELETE FROM command WHERE until < ?1->>'now'",
        json!({"now": change.now.at.0}),
    )
}
