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
fn unlocking(mut bytes: &[u8]) -> bool {
    while let Some(pos) = bytes.iter().position(|b| *b == b'"') {
        let (_, rest) = bytes.split_at(pos);
        let mut strings = serde_json::Deserializer::from_slice(rest).into_iter::<String>();
        let Some(Ok(word)) = strings.next() else {
            break;
        };
        if word.trim().eq_ignore_ascii_case("unlocked") {
            return true;
        }
        bytes = rest.get(strings.byte_offset()..).unwrap_or_default();
    }
    false
}

fn rebuild(bytes: &[u8]) -> Result<Bytes, Problem> {
    let original: Value = serde_json::from_slice(bytes).map_err(|_| BAD)?;
    if unlocking(bytes) {
        return Err(APP);
    }

    // Parse the bytes as structs so duplicate fields can't disappear into a map.
    let order: Order = serde_json::from_slice(bytes).map_err(|_| BAD)?;
    let clean = match order.state {
        State::Word(word) if word == "locked" => json!({"state":"locked"}),
        State::Setting(s) => {
            let level = s.speed.or(s.brightness);
            if (s.speed.is_some() && s.brightness.is_some())
                || (s.on.is_none() && level.is_none())
                || level.is_some_and(|v| !(1..=100).contains(&v))
            {
                return Err(BAD);
            }
            json!({"state":s})
        }
        _ => return Err(BAD),
    };
    // Serde structs may also accept positional arrays, and Option accepts
    // explicit nulls. Only the object form without nulls is on the wire.
    if clean != original {
        return Err(BAD);
    }
    Ok(Bytes::from(clean.to_string()))
}

impl Agent {
    pub async fn order(&self, name: &str, bytes: &[u8]) -> Result<Answer, Problem> {
        let body = rebuild(bytes)?;
        self.check_rate().await?;
        if self.feed.lock().await.silent() {
            return Err(SILENT);
        }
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
        let error = reply
            .bytes(4096)
            .await
            .and_then(|b| serde_json::from_slice::<Value>(&b).ok());
        Err(problem(status, error.as_ref().and_then(|e| e.get("error"))))
    }
}

// The house currently sends short sentences. Never relay its words, headers,
// or status blindly, even if the reply is a redirect or mentions the key.
fn problem(status: StatusCode, error: Option<&Value>) -> Problem {
    let reason = error
        .and_then(|e| e.get("code").unwrap_or(e).as_str())
        .unwrap_or("");
    match status {
        StatusCode::NOT_FOUND => Problem(status, "no_such_device", "There is no such device."),
        StatusCode::FORBIDDEN | StatusCode::UNAUTHORIZED => DENIED,
        StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY => BAD,
        StatusCode::CONFLICT => match reason {
            "door_open" | "the door is open" => Problem(status, "door_open", "The door is open."),
            "replaced" | "there was a newer order" => {
                Problem(status, "replaced", "Another change came first.")
            }
            "unlock_first"
            | "the bolt was out in an open door: unlock it once, then lock again" => {
                Problem(status, "unlock_first", "Unlock the door in the app first.")
            }
            _ => Problem(status, "ask_again", "Please try again."),
        },
        StatusCode::BAD_GATEWAY => match reason {
            "jammed" | "the bolt is jammed" => Problem(status, "jammed", "The lock is stuck."),
            "no_answer" | "the device is not connected" => NO_ANSWER,
            _ => Problem(status, "device_failed", "The device couldn't do that."),
        },
        _ => NO_ANSWER,
    }
}
