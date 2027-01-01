//! What each installation sets for itself, in `wrangler.jsonc` and as secrets. Without a setting the
//! part that needs it is closed, never open.
#![expect(
    clippy::disallowed_methods,
    reason = "the one place that reads settings"
)]
use crate::ai;
use base64ct::{Base64, Encoding};
use worker::Env;

/// The only host this Worker answers for, with the port if it isn't the usual one.
pub fn host(env: &Env) -> Option<String> {
    text(env, "HOST")
}

/// Who signs the tokens in front of `/signin`. The setting is only a team's name, so no setting can
/// point this at anything but Cloudflare Access.
pub fn access_issuer(env: &Env) -> Option<String> {
    let team = text(env, "ACCESS_TEAM")?;
    let plain = |c: char| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-';
    team.chars()
        .all(plain)
        .then(|| format!("https://{team}.cloudflareaccess.com"))
}

/// Which application a token has to be for: the one in front of `/signin`.
pub fn access_audience(env: &Env) -> Option<String> {
    text(env, "ACCESS_AUDIENCE")
}

/// The same for the application in front of `/mcp`, where a parent signs in for their own Claude. `None` closes that
/// address and hides it in the app. With the audience of the pages it stays closed too: one token would open both.
pub fn claude_audience(env: &Env) -> Option<String> {
    text(env, "ACCESS_CLAUDE_AUDIENCE").filter(|own| access_audience(env).as_ref() != Some(own))
}

/// The key under which the Directory knows addresses. A new key means finding everybody's door again.
pub fn address_key(env: &Env) -> Option<String> {
    env.secret("ADDRESS_KEY").ok().map(|key| key.to_string())
}

/// The key behind everything sealed (`seal.rs`): 32 random bytes in base64. Without it, or with
/// anything else in its place, nothing is sealed and nothing opens.
pub fn seal_key(env: &Env) -> Option<[u8; 32]> {
    key(env, "SEAL_KEY")
}

/// The key that signs every call to our objects (`objects.rs`): 32 random bytes in base64. Without it, or with
/// anything else in its place, nothing is asked and nothing answered.
///
/// It is one of its own because the operator's program needs it too, and that one opens nothing that is sealed.
pub fn object_key(env: &Env) -> Option<[u8; 32]> {
    key(env, "OBJECT_KEY")
}

/// What Apple gave for sending notifications to the app. Its key is a secret.
pub struct Apple {
    pub key: String,
    pub key_id: String,
    pub team: String,
    /// The app's bundle ID.
    pub topic: String,
}

impl Apple {
    /// `None` unless all of it is there: then no notification is sent.
    pub fn from(env: &Env) -> Option<Self> {
        Some(Self {
            key: env.secret("APNS_KEY").ok()?.to_string(),
            key_id: text(env, "APNS_KEY_ID")?,
            team: text(env, "APNS_TEAM_ID")?,
            topic: text(env, "APNS_TOPIC")?,
        })
    }
}

/// Our client at Google, for reading calendars. It isn't the one with which Cloudflare signs parents in.
pub struct Google {
    pub id: String,
    pub secret: String,
    /// Where Google sends a parent back to. Google knows it too, and takes no other.
    pub back: String,
}

impl Google {
    pub fn from(env: &Env) -> Option<Self> {
        Some(Self {
            id: text(env, "GOOGLE_CLIENT_ID")?,
            secret: env.secret("GOOGLE_CLIENT_SECRET").ok()?.to_string(),
            back: format!("https://{}/api/calendar/google/callback", host(env)?),
        })
    }
}

/// Whether this server has AI help at all. Anything but this word is no.
pub fn ai_help(env: &Env) -> bool {
    text(env, "AI_HELP").as_deref() == Some("on")
}

/// The AI service that whoever runs this server pays for.
pub struct Included {
    pub model: String,
    pub key: ai::Key,
}

impl Included {
    /// `None` unless all of it is there. Only Anthropic can be paid for like this (`ai.rs`): OpenAI's
    /// condition is one that a parent confirms for an account of their own.
    pub fn from(env: &Env) -> Option<Self> {
        text(env, "AI_SERVICE").filter(|service| service == "anthropic")?;
        Some(Self {
            model: text(env, "AI_MODEL")?,
            key: ai::Key::new(env.secret("AI_KEY").ok()?.to_string()),
        })
    }
}

fn key(env: &Env, name: &str) -> Option<[u8; 32]> {
    let text = env.secret(name).ok()?.to_string();
    Base64::decode_vec(text.trim()).ok()?.try_into().ok()
}

fn text(env: &Env, name: &str) -> Option<String> {
    let text = env.var(name).ok()?.to_string();
    Some(text).filter(|text| !text.is_empty())
}
