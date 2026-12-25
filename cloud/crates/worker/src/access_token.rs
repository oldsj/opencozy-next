//! Who is signing in: the token that Cloudflare Access adds to a request for `/signin`, checked again
//! here. So a wrong route or a missing rule in Access lets nobody in, instead of everybody.
//!
//! There is no other way to sign in, on any machine. For tests and `make dev`, `local/world.mjs`
//! stands in for Access: it signs tokens with a key it has just made, and answers when the Worker asks
//! for the keys.
use crate::{
    fault::Fault,
    runtime::{hash, now_ms, object, read, subtle},
    settings,
};
use base64ct::{Base64UrlUnpadded, Encoding};
use serde::{Deserialize, de::DeserializeOwned};
use std::cell::RefCell;
use wasm_bindgen::{JsCast, JsValue};
use wasm_bindgen_futures::JsFuture;
use worker::{Env, Fetch, Method, Request, RequestInit, RequestRedirect};

/// A token can be good for a day or a month. As proof of a sign-in just now, two minutes.
const OLDEST_S: i64 = 120;
/// How far Access's clock and ours may be apart.
const SKEW_S: i64 = 5;
const KEEP_KEYS_MS: i64 = 60 * 60 * 1000;
const ASK_AT_MOST_EVERY_MS: i64 = 60 * 1000;
const LONGEST_KEYS: usize = 100_000;

/// A token that passed every check here. Whether it was used before is for the Directory to say.
pub struct Checked {
    pub address: String,
    /// Knows the token again. Made from what Access signed: a signature might be written in two ways.
    pub token: String,
    /// When it is too old to be tried again, in seconds since 1970.
    pub until: i64,
}

#[derive(Deserialize)]
struct Header {
    alg: String,
    kid: String,
}

#[derive(Deserialize)]
struct Claims {
    iss: String,
    aud: Vec<String>,
    iat: i64,
    exp: i64,
    email: String,
}

#[derive(Deserialize)]
struct Keys {
    keys: Vec<serde_json::Value>,
}

#[derive(Deserialize)]
struct Jwk {
    kid: String,
    n: String,
    e: String,
}

type Key = (String, web_sys::CryptoKey);

struct Known {
    keys: Vec<Key>,
    asked: i64,
}

thread_local! {
    /// Access's public keys, kept while this copy of the Worker lives.
    static KNOWN: RefCell<Known> = const { RefCell::new(Known { keys: Vec::new(), asked: 0 }) };
}

/// `None` for anything but a token made for this app less than two minutes ago. The signature comes
/// last, so nonsense never makes us ask Access for its keys.
pub async fn check(request: &Request, env: &Env) -> Result<Option<Checked>, Fault> {
    let (Some(issuer), Some(audience), Some(token)) = (
        settings::access_issuer(env),
        settings::access_audience(env),
        request.headers().get("Cf-Access-Jwt-Assertion")?,
    ) else {
        return Ok(None);
    };
    let Some((signed, signature)) = token.rsplit_once('.') else {
        return Ok(None);
    };
    let Some((header, claims)) = signed.split_once('.') else {
        return Ok(None);
    };
    let (Some(header), Some(claims)) = (part::<Header>(header), part::<Claims>(claims)) else {
        return Ok(None);
    };
    let Ok(signature) = Base64UrlUnpadded::decode_vec(signature) else {
        return Ok(None);
    };

    let now_ms = now_ms();
    let now = now_ms / 1000;
    let until = claims.iat.saturating_add(OLDEST_S);
    let meant_for_us = header.alg == "RS256" && claims.iss == issuer && claims.aud == [audience];
    let just_made = claims.iat <= now + SKEW_S && until >= now && claims.exp + SKEW_S >= now;
    if !meant_for_us || !just_made || claims.email.is_empty() {
        return Ok(None);
    }
    let Some(key) = key(&header.kid, &issuer, now_ms).await? else {
        return Ok(None);
    };
    let check = subtle()?.verify_with_str_and_u8_array_and_u8_array(
        "RSASSA-PKCS1-v1_5",
        &key,
        &signature,
        signed.as_bytes(),
    )?;
    let valid = JsFuture::from(check).await? == JsValue::TRUE;
    Ok(valid.then(|| Checked {
        address: claims.email,
        token: hash(signed),
        until,
    }))
}

fn part<T: DeserializeOwned>(text: &str) -> Option<T> {
    serde_json::from_slice(&Base64UrlUnpadded::decode_vec(text).ok()?).ok()
}

async fn key(id: &str, issuer: &str, now: i64) -> Result<Option<web_sys::CryptoKey>, Fault> {
    let find = || {
        KNOWN.with_borrow(|known| {
            let (_, key) = known.keys.iter().find(|(kid, _)| kid == id)?;
            Some(key.clone())
        })
    };
    let age = now - KNOWN.with_borrow(|known| known.asked);
    let found = find();
    // An unknown id may be a new key, but made-up ids must not make us ask again each time, nor when
    // Access doesn't answer.
    if age < ASK_AT_MOST_EVERY_MS || (found.is_some() && age < KEEP_KEYS_MS) {
        return Ok(found);
    }
    KNOWN.with_borrow_mut(|known| known.asked = now);
    let keys = fetch_keys(issuer).await?;
    KNOWN.set(Known { keys, asked: now });
    Ok(find())
}

async fn fetch_keys(issuer: &str) -> Result<Vec<Key>, Fault> {
    let mut init = RequestInit::new();
    init.with_method(Method::Get)
        .with_redirect(RequestRedirect::Manual);
    let asked = Request::new_with_init(&format!("{issuer}/cdn-cgi/access/certs"), &init)?;
    let mut answer = Fetch::Request(asked).send().await?;
    let body = match answer.status_code() {
        200 => read(answer.stream()?, LONGEST_KEYS).await?,
        _ => None,
    };
    let mut keys = Vec::new();
    for key in serde_json::from_slice::<Keys>(&body.unwrap_or_default())?.keys {
        // One of a kind we don't know must not shut out everybody whose token has another.
        if let Ok(jwk) = serde_json::from_value::<Jwk>(key)
            && let Ok(key) = import(&jwk).await
        {
            keys.push((jwk.kid, key));
        }
    }
    Ok(keys)
}

async fn import(jwk: &Jwk) -> Result<web_sys::CryptoKey, JsValue> {
    let rsa = object([
        ("kty", "RSA".into()),
        ("n", jwk.n.as_str().into()),
        ("e", jwk.e.as_str().into()),
    ])?;
    let algorithm = object([
        ("name", "RSASSA-PKCS1-v1_5".into()),
        ("hash", "SHA-256".into()),
    ])?;
    let uses = js_sys::Array::of1(&"verify".into());
    let import = subtle()?.import_key_with_object("jwk", &rsa, &algorithm, false, &uses)?;
    Ok(JsFuture::from(import).await?.unchecked_into())
}
