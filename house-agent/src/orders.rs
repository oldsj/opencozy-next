//! The only writable path to the house. No generic proxy and no ticket route.
use std::time::Duration;

use hyper::body::Bytes;
use hyper::header::AUTHORIZATION;
use hyper::{Request, Response, StatusCode};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::http::{self, Answer, BAD, DENIED, Problem};
use crate::{Agent, upstream};

const APP: Problem = Problem(
    StatusCode::FORBIDDEN,
    "door_needs_app",
    "Use the app to unlock the door.",
);
const NEEDS_APP: Problem = Problem(
    StatusCode::FORBIDDEN,
    "needs_app",
    "Use the app for the garage door or alarm.",
);
const NO_DEVICE: Problem = Problem(
    StatusCode::NOT_FOUND,
    "no_such_device",
    "There is no such device.",
);
const SILENT: Problem = Problem(
    StatusCode::SERVICE_UNAVAILABLE,
    "house_silent",
    "The house isn't answering.",
);
const NO_ANSWER: Problem = Problem(
    StatusCode::GATEWAY_TIMEOUT,
    "no_answer",
    "There was no answer.",
);

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Order {
    state: State,
}

#[derive(Deserialize)]
#[serde(untagged)]
enum State {
    Word(String),
    Setting(Setting),
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
struct Setting {
    #[serde(skip_serializing_if = "Option::is_none")]
    on: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    speed: Option<u8>,
    #[serde(skip_serializing_if = "Option::is_none")]
    brightness: Option<u8>,
}

// For the refusal code, inspect every decoded JSON string in source order.
// Looking in a parsed object would miss a value hidden by a duplicate key.
// Only the typed allowlist below can authorize sending anything.
fn check_words(mut bytes: &[u8]) -> Result<(), Problem> {
    let mut refusal = Ok(());
    while let Some(pos) = bytes.iter().position(|b| *b == b'"') {
        let (_, rest) = bytes.split_at(pos);
        let mut strings = serde_json::Deserializer::from_slice(rest).into_iter::<String>();
        let word = strings.next().ok_or(BAD)?.map_err(|_| BAD)?;
        bytes = rest.get(strings.byte_offset()..).ok_or(BAD)?;
        // "on" is also the field name for a light. Only a key can be
        // followed by a colon in the already validated JSON.
        if word == "on" && bytes.trim_ascii_start().starts_with(b":") {
            continue;
        }
        match word.trim().to_ascii_lowercase().as_str() {
            "unlocked" => return Err(APP),
            "open" | "on" | "off" => refusal = Err(NEEDS_APP),
            _ => {}
        }
    }
    refusal
}

fn rebuild(bytes: &[u8]) -> Result<(Bytes, bool), Problem> {
    let original: Value = serde_json::from_slice(bytes).map_err(|_| BAD)?;
    check_words(bytes)?;

    // Parse the bytes as structs so duplicate fields can't disappear into a map.
    let order: Order = serde_json::from_slice(bytes).map_err(|_| BAD)?;
    let (clean, locking) = match order.state {
        State::Word(word) if word == "locked" => (json!({"state":"locked"}), true),
        State::Setting(s) => {
            let level = s.speed.or(s.brightness);
            if (s.speed.is_some() && s.brightness.is_some())
                || (s.on.is_none() && level.is_none())
                || level.is_some_and(|v| !(1..=100).contains(&v))
            {
                return Err(BAD);
            }
            (json!({"state":s}), false)
        }
        _ => return Err(BAD),
    };
    // Serde structs may also accept positional arrays, and Option accepts
    // explicit nulls. Only the object form without nulls is on the wire.
    if clean != original {
        return Err(BAD);
    }
    Ok((Bytes::from(clean.to_string()), locking))
}

impl Agent {
    pub async fn order(
        &self,
        name: &str,
        bytes: &[u8],
        connection: &http::Connection,
    ) -> Result<Answer, Problem> {
        let (body, locking) = rebuild(bytes)?;
        let feed = self.feed.lock().await;
        let kind = feed.kind(name);
        // Only these can be switched. The house refuses a lock, a garage door
        // and an alarm as well: this is the second check, before it is asked.
        if !locking && kind.is_some_and(|k| !matches!(k, "fan" | "light" | "plug")) {
            return Err(DENIED);
        }
        if feed.silent() {
            return Err(SILENT);
        }
        if !locking && kind.is_none() {
            return Err(NO_DEVICE);
        }
        // Even a misplaced "locked" sent to a lamp cannot spend a lock's turn,
        // and lamps that never answer cannot fill the places of a lock.
        let allowance = if locking && kind == Some("lock") {
            &self.locks
        } else {
            connection.reserve(&self.changes)?;
            &self.controls
        };
        drop(feed);
        allowance.take().await?;
        let request = Request::patch(format!("/devices/{name}"))
            .header(AUTHORIZATION, self.key.bearer())
            .header("content-type", "application/json");
        let reply = upstream::send(self.settings.house, request, body, Duration::from_secs(38))
            .await
            .ok_or(NO_ANSWER)?;
        let status = reply.response.status();
        if status == StatusCode::NO_CONTENT {
            let mut answer = Response::new(http::Content::Fixed(Default::default()));
            *answer.status_mut() = status;
            return Ok(answer);
        }
        // Only the top-level code is meaningful. Discard the house's words.
        let error = reply
            .bytes(4096)
            .await
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok());
        let code = error
            .as_ref()
            .and_then(|e| e.get("code"))
            .and_then(Value::as_str);
        Err(problem(status, code.unwrap_or_default()))
    }
}

fn problem(status: StatusCode, code: &str) -> Problem {
    match status {
        StatusCode::NOT_FOUND => NO_DEVICE,
        StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED => DENIED,
        StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => BAD,
        StatusCode::CONFLICT => match code {
            "door_open" => Problem(status, "door_open", "The door is open."),
            "replaced" => Problem(status, "replaced", "Another change came first."),
            "unlock_first" => Problem(status, "unlock_first", "Unlock the door in the app first."),
            _ => Problem(status, "ask_again", "Please try again."),
        },
        StatusCode::BAD_GATEWAY => match code {
            "jammed" => Problem(status, "jammed", "The lock is stuck."),
            "not_connected" => NO_ANSWER,
            _ => Problem(status, "device_failed", "The device couldn't do that."),
        },
        _ => NO_ANSWER,
    }
}
