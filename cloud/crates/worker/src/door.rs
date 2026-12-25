//! What a caller shows at the door, and the names under which the Directory and the households know
//! it. Nobody stores a token: a door is its hash, made together with the place it belongs in, so a
//! wall screen's cookie is worth nothing in a header.
use crate::{fault::Fault, runtime::hash, settings};
use api::access::Kind;
use base64ct::{Base64UrlUnpadded, Encoding};
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use uuid::Uuid;
use worker::{Env, Request};

/// Cookies of the web app: a parent's, a wall screen's, and the one of a child's page on their device.
pub const SESSION: &str = "__Host-session";
pub const DISPLAY: &str = "__Host-display";
pub const DEVICE: &str = "__Host-device";
const BEARER: &str = "bearer";

/// Tokens in a header say what they are, for whoever finds one.
const PREFIXES: [(Kind, &str); 3] = [
    (Kind::Phone, "ocp_"),
    (Kind::Service, "ocz_"),
    (Kind::Assistant, "oca_"),
];

#[derive(Clone, Debug, Serialize, Deserialize)]
pub enum Shown {
    /// The door of a token.
    Token(String),
    Signed(Signed),
}

/// A child's device signs each request with a key that never leaves it.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct Signed {
    pub device: Uuid,
    /// As sent, because it is part of what was signed.
    pub timestamp: String,
    pub nonce: String,
    pub signature: String,
}

impl Shown {
    pub fn door(&self) -> String {
        match self {
            Self::Token(door) => door.clone(),
            Self::Signed(signed) => of_device(signed.device),
        }
    }
}

pub fn of_device(device: Uuid) -> String {
    format!("device:{device}")
}

/// The door of a token of this kind, and the token as its owner gets it.
pub fn new_token(kind: Kind, random: [u8; 32]) -> (String, String) {
    let place = match kind {
        Kind::Adult => SESSION,
        Kind::Display => DISPLAY,
        Kind::DeviceWeb => DEVICE,
        Kind::Phone | Kind::Service | Kind::Assistant | Kind::Device => BEARER,
    };
    let prefix = PREFIXES.iter().find(|(of, _)| *of == kind);
    let prefix = prefix.map_or("", |(_, prefix)| prefix);
    let token = format!("{prefix}{}", Base64UrlUnpadded::encode_string(&random));
    (of_token(place, &token), token)
}

fn of_token(place: &str, token: &str) -> String {
    hash(format!("{place}:{token}"))
}

/// The door of a code that a phone swaps for a session.
pub fn of_code(code: &str) -> String {
    of_token("code", code)
}

/// The door of a parent's address. The Directory sees no address, and can't try out likely ones
/// without the key. `None` while there is no key: then nobody can sign in.
pub fn of_address(env: &Env, address: &str) -> Option<String> {
    let mut mac = Hmac::<Sha256>::new_from_slice(settings::address_key(env)?.as_bytes()).ok()?;
    mac.update(plain_address(address).as_bytes());
    let code = Base64UrlUnpadded::encode_string(&mac.finalize().into_bytes());
    Some(format!("address:{code}"))
}

/// Only A to Z change: other alphabets have letters whose small form is one of ours.
pub fn plain_address(address: &str) -> String {
    address.trim().to_ascii_lowercase()
}

/// What this request shows, in the order in which it counts. A signature or a header decides alone.
/// So does a child's page: on their device nothing else may answer for it.
pub fn shown(request: &Request) -> Result<Vec<Shown>, Fault> {
    let header = |name| request.headers().get(name);
    if let Some(device) = header("X-OpenCozy-Device")? {
        let sent = |name| header(name).map(Option::unwrap_or_default);
        let Ok(device) = device.parse() else {
            return Ok(Vec::new());
        };
        return Ok(vec![Shown::Signed(Signed {
            device,
            timestamp: sent("X-OpenCozy-Timestamp")?,
            nonce: sent("X-OpenCozy-Nonce")?,
            signature: sent("X-OpenCozy-Signature")?,
        })]);
    }
    if let Some(sent) = header("Authorization")? {
        let token = sent.strip_prefix("Bearer ").filter(|token| {
            let known = |(_, prefix): &(Kind, &str)| token.strip_prefix(prefix).is_some_and(random);
            PREFIXES.iter().any(known)
        });
        let door = token.map(|token| Shown::Token(of_token(BEARER, token)));
        return Ok(door.into_iter().collect());
    }
    if has_cookie(request, DEVICE)? {
        return Ok(cookie(request, DEVICE)?.into_iter().collect());
    }
    let both = [cookie(request, SESSION)?, cookie(request, DISPLAY)?];
    Ok(both.into_iter().flatten().collect())
}

/// The door of the token in this cookie, if it could be one of ours.
pub fn cookie(request: &Request, name: &str) -> Result<Option<Shown>, Fault> {
    let token = cookie_text(request, name)?.filter(|token| random(token));
    Ok(token.map(|token| Shown::Token(of_token(name, &token))))
}

pub fn has_cookie(request: &Request, name: &str) -> Result<bool, Fault> {
    Ok(cookie_text(request, name)?.is_some())
}

fn cookie_text(request: &Request, name: &str) -> Result<Option<String>, Fault> {
    let all = request.headers().get("Cookie")?.unwrap_or_default();
    let mut all = all.split(';').filter_map(|one| one.trim().split_once('='));
    Ok(all
        .find(|(known, _)| *known == name)
        .map(|(_, value)| value.to_owned()))
}

/// 32 random bytes as 43 characters.
pub fn random(text: &str) -> bool {
    let plain = |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'_';
    text.len() == 43 && text.bytes().all(plain)
}
