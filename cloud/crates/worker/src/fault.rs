//! What can go wrong: what the caller gets to know about it, and what the log does.
use rules::Refusal;
use std::borrow::Cow;
use std::panic::Location;

#[derive(Debug)]
pub enum Fault {
    /// The caller's mistake, or the wrong moment.
    Refused(Refused),
    /// Ours. Already logged.
    Broken,
}

/// A status, a stable code, and words that a parent or a child can be shown.
#[derive(Debug)]
pub struct Refused {
    pub status: u16,
    /// Fixed text, because it goes into the log: nothing a person wrote can end up in it.
    pub code: &'static str,
    pub words: Cow<'static, str>,
}

pub fn refused(status: u16, code: &'static str, words: impl Into<Cow<'static, str>>) -> Fault {
    let words = words.into();
    Fault::Refused(Refused {
        status,
        code,
        words,
    })
}

pub fn refuse<T>(
    status: u16,
    code: &'static str,
    words: impl Into<Cow<'static, str>>,
) -> Result<T, Fault> {
    Err(refused(status, code, words))
}

pub fn not_found() -> Fault {
    refused(404, "not_found", "Not found.")
}

/// Saved from a page that shows an older version.
pub fn stale(what: &str) -> Fault {
    let words = format!("Someone changed this {what} meanwhile. Reload and try again.");
    refused(409, "version_conflict", words)
}

/// For what has to be there: our own tables have checked it.
#[track_caller]
pub fn must<T>(value: Option<T>) -> Result<T, Fault> {
    match value {
        Some(value) => Ok(value),
        None => Err(Fault::broken(Location::caller())),
    }
}

/// The rules said no.
impl From<Refusal> for Fault {
    fn from(refusal: Refusal) -> Self {
        let status = match refusal {
            Refusal::NotFound => 404,
            Refusal::InvalidAmount | Refusal::InvalidHours | Refusal::InvalidOpenHours => 422,
            _ => 409,
        };
        refused(status, refusal.code(), refusal.to_string())
    }
}

impl Fault {
    /// An error's text can quote a person's words, so the log gets the line of code and nothing else.
    #[expect(
        clippy::disallowed_macros,
        reason = "a place in the code is all it says"
    )]
    pub fn broken(at: &Location) -> Self {
        worker::console_error!("failed at {}:{}", at.file(), at.line());
        Self::Broken
    }
}

macro_rules! broken_by {
    ($($error:ty),*) => {$(
        impl From<$error> for Fault {
            #[track_caller] // the line with the `?`, not this one
            fn from(_: $error) -> Self {
                Self::broken(Location::caller())
            }
        }
    )*};
}
broken_by!(worker::Error, serde_json::Error, wasm_bindgen::JsValue);
