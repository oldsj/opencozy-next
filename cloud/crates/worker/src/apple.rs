//! Sending a notification through Apple. The key only signs: no part of it is in an answer, an error or
//! the log, and neither is what Apple answers.
use crate::{
    fault::{Fault, must},
    runtime::{now_ms, object, read, subtle},
    settings::Apple,
};
use base64ct::{Base64, Base64UrlUnpadded, Encoding};
use serde::Deserialize;
use serde_json::{Value, json};
use wasm_bindgen::{JsCast, JsValue};
use wasm_bindgen_futures::JsFuture;
use worker::{Env, Fetch, Headers, Method, Request, RequestInit, RequestRedirect};

/// The other jobs of this household wait while Apple is asked.
const PATIENCE_MS: u32 = 5_000;
const LONGEST_ANSWER: usize = 4096;

pub struct Notification {
    /// Shown to a person. A silent one only wakes the app.
    pub shown: bool,
    /// A later one with the same text here takes the place of this one. At most 64 bytes.
    pub replaces: String,
    /// Until when Apple may still deliver it, in seconds since 1970.
    pub until: i64,
    pub payload: Value,
}

pub enum Sent {
    Yes,
    /// The app isn't there any more, or was never one of ours.
    NoSuchAddress,
    /// Apple doesn't take our proof. A new one may help.
    NotUs,
    /// Apple is busy, or can't be reached.
    Later,
    /// It will never take this one.
    Never,
}

/// Apple's proof of who is sending: good for an hour, and Apple minds a new one more often than every 20
/// minutes. `None` when it isn't set up.
pub async fn proof(env: &Env) -> Result<Option<String>, Fault> {
    let Some(apple) = Apple::from(env) else {
        return Ok(None);
    };
    let part = |value: Value| Base64UrlUnpadded::encode_string(value.to_string().as_bytes());
    let header = part(json!({"alg": "ES256", "kid": apple.key_id}));
    let claims = part(json!({"iss": apple.team, "iat": now_ms() / 1000}));
    let signed = format!("{header}.{claims}");
    // The dashboard's field may turn the file's line breaks into spaces, or drop them.
    let key: String = apple
        .key
        .replace("-----BEGIN PRIVATE KEY-----", "")
        .replace("-----END PRIVATE KEY-----", "")
        .replace("\\n", "")
        .split_whitespace()
        .collect();
    let key = must(Base64::decode_vec(&key).ok())?;
    let signature = Base64UrlUnpadded::encode_string(&sign(&key, signed.as_bytes()).await?);
    Ok(Some(format!("{signed}.{signature}")))
}

async fn sign(key: &[u8], text: &[u8]) -> Result<Vec<u8>, JsValue> {
    let curve = object([("name", "ECDSA".into()), ("namedCurve", "P-256".into())])?;
    let uses = js_sys::Array::of1(&"sign".into());
    let key = js_sys::Uint8Array::from(key);
    let import = subtle()?.import_key_with_object("pkcs8", &key, &curve, false, &uses)?;
    let key: web_sys::CryptoKey = JsFuture::from(import).await?.unchecked_into();
    let how = object([("name", "ECDSA".into()), ("hash", "SHA-256".into())])?;
    let signature = subtle()?.sign_with_object_and_u8_array(&how, &key, text)?;
    Ok(js_sys::Uint8Array::new(&JsFuture::from(signature).await?).to_vec())
}

/// `development` is for an app that was installed from Xcode: Apple has a server of its own for those.
pub async fn send(
    env: &Env,
    proof: &str,
    token: &str,
    development: bool,
    notification: &Notification,
) -> Result<Sent, Fault> {
    let Some(apple) = Apple::from(env) else {
        return Ok(Sent::Never);
    };
    let server = if development {
        "https://api.sandbox.push.apple.com"
    } else {
        "https://api.push.apple.com"
    };
    let (kind, priority) = if notification.shown {
        ("alert", "10")
    } else {
        ("background", "5")
    };
    let headers = Headers::new();
    for (name, value) in [
        ("authorization", &*format!("bearer {proof}")),
        ("apns-topic", &apple.topic),
        ("apns-push-type", kind),
        ("apns-priority", priority),
        ("apns-collapse-id", &notification.replaces),
        ("apns-expiration", &notification.until.to_string()),
        ("content-type", "application/json"),
    ] {
        headers.set(name, value)?;
    }
    let mut asked = RequestInit::new();
    asked
        .with_method(Method::Post)
        .with_headers(headers)
        .with_body(Some(notification.payload.to_string().into()))
        .with_redirect(RequestRedirect::Manual); // which would take the proof elsewhere
    let asked = Request::new_with_init(&format!("{server}/3/device/{token}"), &asked)?;
    let limit = web_sys::AbortSignal::timeout_with_u32(PATIENCE_MS).into();
    let Ok(mut answer) = Fetch::Request(asked).send_with_signal(&limit).await else {
        return Ok(Sent::Later);
    };

    #[derive(Deserialize)]
    struct Why {
        reason: String,
    }
    let status = answer.status_code();
    let why = match answer.stream() {
        Ok(body) if status != 200 => read(body, LONGEST_ANSWER).await.ok().flatten(),
        _ => None,
    };
    let why = why.and_then(|why| serde_json::from_slice::<Why>(&why).ok());
    let gone = ["BadDeviceToken", "Unregistered", "DeviceTokenNotForTopic"];
    Ok(match status {
        200 => Sent::Yes,
        410 => Sent::NoSuchAddress,
        400 if why.is_some_and(|why| gone.contains(&&*why.reason)) => Sent::NoSuchAddress,
        403 => Sent::NotUs,
        429 | 500.. => Sent::Later,
        _ => Sent::Never,
    })
}
