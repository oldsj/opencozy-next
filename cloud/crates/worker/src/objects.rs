//! Asking our own objects, the Directory and the households.
//!
//! An object answers only a call that is signed with the secret `OBJECT_KEY`. The signature is about the kind
//! of object, its ID, the time and the call's exact bytes, so it is good for that call to that object, for a
//! minute. `cloud/operator/signed.js` makes the same one for the operator and the tests.
use crate::{
    answer::Answer,
    directory,
    fault::{Fault, must},
    front, household,
    runtime::{now_ms, read},
    settings,
};
use base64ct::{Base64, Base64UrlUnpadded, Encoding};
use futures_util::future::{Either, select};
use hmac::{Hmac, KeyInit, Mac};
use serde::{Serialize, de::DeserializeOwned};
use sha2::Sha256;
use std::{panic::Location, pin::pin, time::Duration};
use worker::{
    Delay, Env, Headers, Method, ObjectNamespace, Request, RequestInit, Response, ResponseBuilder,
    State, Stub,
};

/// The two kinds of objects, by the names of their bindings.
pub const DIRECTORY: &str = "DIRECTORY";
pub const HOUSEHOLD: &str = "HOUSEHOLD";

/// The most one of these calls may carry: a body of the contract's largest size, as text in JSON.
const LARGEST: usize = 8 << 20;
/// Has the call when somebody opens a WebSocket: such a request has no body.
const CALL: &str = "X-Call";
/// When a call was signed, in milliseconds since 1970, and the signature, with a dot between them.
const SIGNED: &str = "X-Signed";
/// How far that may be from the object's own time, either way.
const WINDOW_MS: u64 = 60_000;
/// What a household's object answers when another one has the family now.
const GONE: u16 = 410;
/// How long a household waits for another object where its jobs must go on.
const PATIENCE: Duration = Duration::from_secs(10);

pub async fn directory<T: DeserializeOwned>(env: &Env, call: &directory::Call) -> Result<T, Fault> {
    ask(env, DIRECTORY, "directory", call).await
}

/// Without an answer in time it is an error. A household that waited on would neither do its jobs nor tell anybody
/// that its backups have stopped. What was asked may still be done later.
pub async fn in_time<T>(answer: impl Future<Output = Result<T, Fault>>) -> Result<T, Fault> {
    match select(pin!(answer), Delay::from(PATIENCE)).await {
        Either::Left((answer, _)) => answer,
        Either::Right(_) => Err(Fault::broken(Location::caller())),
    }
}

/// `store` is the household's object, as the Directory has it.
pub async fn household<T: DeserializeOwned>(
    env: &Env,
    store: &str,
    call: &household::Call,
) -> Result<T, Fault> {
    ask(env, HOUSEHOLD, store, call).await
}

/// A WebSocket from a household, or its reason for not opening one.
pub async fn listen(
    env: &Env,
    store: &str,
    call: &household::Call,
) -> Result<Result<Response, Answer>, Fault> {
    let (object, id) = named(env, HOUSEHOLD, store)?;
    let call = serde_json::to_vec(call)?;
    let signed = sign(env, HOUSEHOLD, &id, &call)?;
    let call = Base64UrlUnpadded::encode_string(&call);
    let headers = Headers::from_iter([
        ("Upgrade", "websocket"),
        (CALL, call.as_str()),
        (SIGNED, signed.as_str()),
    ]);
    let mut asked = RequestInit::new();
    asked.with_headers(headers);
    let asked = Request::new_with_init("https://object/", &asked)?;
    let mut answer = object.fetch_with_request(asked).await?;
    match answer.status_code() {
        101 => Ok(Ok(answer)),
        200 => Ok(Err(serde_json::from_str(&answer.text().await?)?)),
        GONE => moved(),
        _ => Err(Fault::Broken), // it has logged why
    }
}

/// Whether this household's object is the one with that name. It always knows its ID, but its name only when
/// whoever woke it used the name.
pub fn is_named(env: &Env, state: &State, store: &str) -> Result<bool, Fault> {
    let (_, id) = named(env, HOUSEHOLD, store)?;
    Ok(id == state.id().to_string())
}

/// The object with this name, and its ID.
#[expect(clippy::disallowed_methods, reason = "for those above only")]
fn named(env: &Env, kind: &str, name: &str) -> Result<(Stub, String), Fault> {
    let objects: ObjectNamespace = env.durable_object(kind)?;
    let id = objects.id_from_name(name)?;
    Ok((id.get_stub()?, id.to_string()))
}

async fn ask<T: DeserializeOwned>(
    env: &Env,
    kind: &str,
    name: &str,
    call: &impl Serialize,
) -> Result<T, Fault> {
    let (object, id) = named(env, kind, name)?;
    let call = serde_json::to_string(call)?;
    let signed = sign(env, kind, &id, call.as_bytes())?;
    let mut asked = RequestInit::new();
    asked
        .with_method(Method::Post)
        .with_headers(Headers::from_iter([(SIGNED, signed.as_str())]))
        .with_body(Some(call.into()));
    let asked = Request::new_with_init("https://object/", &asked)?;
    let mut answer = object.fetch_with_request(asked).await?;
    match answer.status_code() {
        200 => Ok(serde_json::from_str(&answer.text().await?)?),
        GONE => moved(),
        _ => Err(Fault::Broken), // it has logged why
    }
}

/// The next request asks the Directory where the family is now.
fn moved<T>() -> Result<T, Fault> {
    front::forget_ways();
    household::moved()
}

/// Nothing is asked without a proper key.
fn sign(env: &Env, kind: &str, id: &str, call: &[u8]) -> Result<String, Fault> {
    let at = now_ms();
    let signature = must(mac(env, kind, id, at, call))?.finalize().into_bytes();
    Ok(format!("{at}.{}", Base64::encode_string(&signature)))
}

/// What is signed. Each part before the call ends with its line, and none of them can have a line break in it.
fn mac(env: &Env, kind: &str, id: &str, at: i64, call: &[u8]) -> Option<Hmac<Sha256>> {
    let mut mac = Hmac::<Sha256>::new_from_slice(&settings::object_key(env)?).ok()?;
    mac.update(format!("OPENCOZY-OBJECT-V1\n{kind}\n{id}\n{at}\n").as_bytes());
    mac.update(call);
    Some(mac)
}

/// The other end, in the object: reads what it is asked, if that is signed for it. Whatever is wrong with a
/// call, the answer and the line in the log are the same.
pub async fn asked<T: DeserializeOwned>(
    kind: &str,
    state: &State,
    env: &Env,
    request: &mut Request,
) -> Result<T, Fault> {
    let call = must(signed(kind, state, env, request).await)?;
    Ok(serde_json::from_slice(&call)?)
}

/// The call's bytes, if the signature is right.
///
/// The time is the real one, also where a test has moved the household's clock. An object knows its own ID always,
/// but its name only when whoever woke it used the name.
///
/// A file that the operator sends along (`household/import.rs`) isn't covered. It stays unread until the call has
/// passed, and comes in the same request, from the one program that signed it. What it may do, the call says.
async fn signed(kind: &str, state: &State, env: &Env, request: &mut Request) -> Option<Vec<u8>> {
    let headers = request.headers();
    let signed = headers.get(SIGNED).ok()??;
    let (at, signature) = signed.split_once('.')?;
    let (at, signature) = (at.parse().ok()?, Base64::decode_vec(signature).ok()?);
    if now_ms().abs_diff(at) > WINDOW_MS {
        return None;
    }
    let call = match headers.get(CALL).ok()? {
        Some(call) => Base64UrlUnpadded::decode_vec(&call).ok()?,
        None => read(request.stream().ok()?, LARGEST).await.ok()??,
    };
    let mac = mac(env, kind, &state.id().to_string(), at, &call)?;
    mac.verify_slice(&signature).ok()?; // takes as long for any wrong one
    Some(call)
}

pub fn gone() -> worker::Result<Response> {
    Ok(ResponseBuilder::new().with_status(GONE).empty())
}

/// What the object answers. A refusal is part of `T`; a fault here is ours.
pub fn answer<T: Serialize>(done: Result<T, Fault>) -> worker::Result<Response> {
    let json = done.and_then(|value| Ok(serde_json::to_string(&value)?));
    match json {
        Ok(json) => Ok(ResponseBuilder::new().fixed(json.into_bytes())),
        Err(_) => Ok(ResponseBuilder::new().with_status(500).empty()),
    }
}
