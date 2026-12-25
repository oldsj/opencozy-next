//! What a caller shows at the door, and the names under which the Directory and the households know
//! it. Nobody stores a token: a door is its hash, made together with the place it belongs in, so a
//! wall screen's cookie is worth nothing in a header.
use crate::{
    fault::{Fault, must},
    runtime::{self, hash},
    settings,
};
use api::access::Kind;
use base64ct::{Base64UrlUnpadded, Encoding};
use hmac::{Hmac, KeyInit, Mac};
use serde::{Deserialize, Serialize};
use sha2::Sha256;
use std::net::IpAddr;
use uuid::Uuid;
use worker::{Env, Request};

/// Cookies of the web app: a parent's, a wall screen's, and the one of a child's page on their device.
pub const SESSION: &str = "__Host-session";
pub const DISPLAY: &str = "__Host-display";
pub const DEVICE: &str = "__Host-device";
/// What a wall screen holds while it waits for a parent to enter its code.
const PAIRING: &str = "__Host-display-pairing";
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

/// Letters and digits that nobody mistakes for one another: 31 of them.
const CODE: &[u8] = b"ABCDEFGHJKMNPQRSTUVWXYZ23456789";

/// A code to type, this many characters long.
pub fn new_code(long: usize) -> Result<String, Fault> {
    let mut code = String::new();
    while code.len() < long {
        for byte in runtime::random::<16>()? {
            // Five bits. The one that is no letter is thrown away, so that all are equally likely.
            if let Some(letter) = CODE.get(usize::from(byte & 31))
                && code.len() < long
            {
                code.push(char::from(*letter));
            }
        }
    }
    Ok(code)
}

/// What the Directory knows a wall's code by, however a parent types it.
pub fn of_wall_code(code: &str) -> String {
    of_token("wall-code", &plain_code(code))
}

fn plain_code(typed: &str) -> String {
    typed.replace(['-', ' '], "").to_ascii_uppercase()
}

/// The door of an offer to pair a child's device: the token in its QR code, and the code to type.
pub fn of_pairing_token(token: &str) -> String {
    of_token("pairing", token)
}

pub fn of_pairing_code(code: &str) -> String {
    of_token("pairing-code", &plain_code(code))
}

/// The door of a link that opens a child's page.
pub fn of_link(token: &str) -> String {
    of_token("link", token)
}

/// The waiting wall that sends this: its door, and the token that will open it. It holds the token from
/// the start. A parent's yes makes the door lead somewhere.
pub fn waiting_wall(request: &Request) -> Result<Option<(String, String)>, Fault> {
    let token = cookie_text(request, PAIRING)?.filter(|token| random(token));
    Ok(token.map(|token| (of_token(DISPLAY, &token), token)))
}

/// Keeps the token of a waiting wall in its browser.
pub fn waiting_cookie(token: &str, seconds: i64) -> String {
    set_cookie(PAIRING, token, seconds)
}

pub fn set_cookie(name: &str, value: &str, seconds: i64) -> String {
    format!("{name}={value}; Path=/; Max-Age={seconds}; HttpOnly; Secure; SameSite=Lax")
}

/// The network that a request comes from, as nothing but a keyed hash. In IPv6 a home has many addresses,
/// which begin alike.
pub fn network(request: &Request, env: &Env) -> Result<String, Fault> {
    let sent = request.headers().get("CF-Connecting-IP")?;
    let network = match sent.and_then(|address| address.parse().ok()) {
        Some(IpAddr::V6(address)) => address.segments().map(|part| part.to_string())[..4].join(":"),
        Some(IpAddr::V4(address)) => address.to_string(),
        None => String::new(), // Cloudflare always says it. Without it they all count as one
    };
    must(keyed(env, &format!("network:{network}")))
}

/// The door of a parent's address. The Directory sees no address, and can't try out likely ones
/// without the key. `None` while there is no key: then nobody can sign in.
pub fn of_address(env: &Env, address: &str) -> Option<String> {
    Some(format!("address:{}", keyed(env, &plain_address(address))?))
}

fn keyed(env: &Env, text: &str) -> Option<String> {
    let mut mac = Hmac::<Sha256>::new_from_slice(settings::address_key(env)?.as_bytes()).ok()?;
    mac.update(text.as_bytes());
    Some(Base64UrlUnpadded::encode_string(
        &mac.finalize().into_bytes(),
    ))
}

/// Only A to Z change: other alphabets have letters whose small form is one of ours.
pub fn plain_address(address: &str) -> String {
    address.trim().to_ascii_lowercase()
}

/// What this request shows, which is one thing only: a signature, a header, or the cookie of a child's page
/// or a wall. What else its browser holds may not answer for it, also when that one is no longer good:
/// a parent's session on a shared screen would count what a child taps as a parent's.
pub fn shown(request: &Request) -> Result<Option<Shown>, Fault> {
    let header = |name| request.headers().get(name);
    if let Some(device) = header("X-OpenCozy-Device")? {
        let sent = |name| header(name).map(Option::unwrap_or_default);
        let Ok(device) = device.parse() else {
            return Ok(None);
        };
        return Ok(Some(Shown::Signed(Signed {
            device,
            timestamp: sent("X-OpenCozy-Timestamp")?,
            nonce: sent("X-OpenCozy-Nonce")?,
            signature: sent("X-OpenCozy-Signature")?,
        })));
    }
    if let Some(sent) = header("Authorization")? {
        let token = sent.strip_prefix("Bearer ").filter(|token| {
            let known = |(_, prefix): &(Kind, &str)| token.strip_prefix(prefix).is_some_and(random);
            PREFIXES.iter().any(known)
        });
        return Ok(token.map(|token| Shown::Token(of_token(BEARER, token))));
    }
    for shared in [DEVICE, DISPLAY] {
        if has_cookie(request, shared)? {
            return cookie(request, shared);
        }
    }
    cookie(request, SESSION)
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
