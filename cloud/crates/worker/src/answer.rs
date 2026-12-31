//! What goes back to a caller of `/api`.
use crate::fault::{Fault, Refused};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Answer {
    pub status: u16,
    /// Nothing for 204, and when one of the next two is there.
    pub json: Option<String>,
    /// Plain text for a person.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub words: Option<String>,
    /// The name of a backup. The Worker sends the file.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub file: Option<String>,
    /// A question to the AI service. What is said there isn't recorded with the answer: `commands.rs` keeps
    /// only this, and looks it up again.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub question: Option<Uuid>,
    /// What went wrong, for the log.
    pub code: Option<String>,
    /// The first answer to the same command, given again.
    pub replayed: bool,
    /// A session for the browser. It is never stored (`commands.rs`).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cookie: Option<String>,
    /// Where the browser goes on: a page of ours.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub to: Option<String>,
}

pub fn ok(value: &impl Serialize) -> Result<Answer, Fault> {
    with(200, value)
}

pub fn created(value: &impl Serialize) -> Result<Answer, Fault> {
    with(201, value)
}

/// The WebSocket goes back in its place (`Done::socket`).
pub const fn switched() -> Answer {
    plain(101, None)
}

/// Not yet.
pub fn waiting(value: &impl Serialize) -> Result<Answer, Fault> {
    with(202, value)
}

/// What is JSON already.
pub fn text(json: String) -> Answer {
    plain(200, Some(json))
}

pub fn words(words: String) -> Answer {
    Answer {
        words: Some(words),
        ..plain(200, None)
    }
}

pub fn file(name: String) -> Answer {
    Answer {
        file: Some(name),
        ..plain(200, None)
    }
}

pub fn nothing() -> Result<Answer, Fault> {
    Ok(plain(204, None))
}

/// For a browser that came here from somewhere else.
pub fn onward(to: String) -> Answer {
    Answer {
        to: Some(to),
        ..plain(303, None)
    }
}

fn with(status: u16, value: &impl Serialize) -> Result<Answer, Fault> {
    Ok(plain(status, Some(serde_json::to_string(value)?)))
}

const fn plain(status: u16, json: Option<String>) -> Answer {
    Answer {
        status,
        json,
        words: None,
        file: None,
        question: None,
        code: None,
        replayed: false,
        cookie: None,
        to: None,
    }
}

impl From<Fault> for Answer {
    fn from(fault: Fault) -> Self {
        let Refused {
            status,
            code,
            words,
        } = match fault {
            Fault::Refused(refused) => refused,
            Fault::Broken => Refused {
                status: 500,
                code: "internal",
                words: "Something went wrong.".into(),
            },
        };
        let json = json!({"error": {"code": code, "message": words}});
        Self {
            code: Some(code.into()),
            ..plain(status, Some(json.to_string()))
        }
    }
}
