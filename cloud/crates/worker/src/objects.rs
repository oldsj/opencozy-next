//! Asking our own objects, the Directory and the households.
use crate::{answer::Answer, directory, fault::Fault, front, household, runtime::read};
use base64ct::{Base64UrlUnpadded, Encoding};
use futures_util::future::{Either, select};
use serde::{Serialize, de::DeserializeOwned};
use std::{panic::Location, pin::pin, time::Duration};
use worker::{
    Delay, Env, Headers, Method, ObjectNamespace, Request, RequestInit, Response, ResponseBuilder,
    Stub,
};

/// The most one of these calls may carry: a body of the contract's largest size, as text in JSON.
const LARGEST: usize = 8 << 20;
/// Has the call when somebody opens a WebSocket: such a request has no body.
const CALL: &str = "X-Call";
/// What a household's object answers when another one has the family now.
const GONE: u16 = 410;
/// How long a household waits for another object where its jobs must go on.
const PATIENCE: Duration = Duration::from_secs(10);

pub async fn directory<T: DeserializeOwned>(env: &Env, call: &directory::Call) -> Result<T, Fault> {
    ask(named(env, "DIRECTORY", "directory")?, call).await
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
    ask(named(env, "HOUSEHOLD", store)?, call).await
}

/// A WebSocket from a household, or its reason for not opening one.
pub async fn listen(
    env: &Env,
    store: &str,
    call: &household::Call,
) -> Result<Result<Response, Answer>, Fault> {
    let call = Base64UrlUnpadded::encode_string(&serde_json::to_vec(call)?);
    let headers = Headers::from_iter([("Upgrade", "websocket"), (CALL, call.as_str())]);
    let mut asked = RequestInit::new();
    asked.with_headers(headers);
    let asked = Request::new_with_init("https://object/", &asked)?;
    let object = named(env, "HOUSEHOLD", store)?;
    let mut answer = object.fetch_with_request(asked).await?;
    match answer.status_code() {
        101 => Ok(Ok(answer)),
        200 => Ok(Err(serde_json::from_str(&answer.text().await?)?)),
        GONE => moved(),
        _ => Err(Fault::Broken), // it has logged why
    }
}

#[expect(clippy::disallowed_methods, reason = "for those above only")]
fn named(env: &Env, binding: &str, name: &str) -> Result<Stub, Fault> {
    let objects: ObjectNamespace = env.durable_object(binding)?;
    Ok(objects.get_by_name(name)?)
}

async fn ask<T: DeserializeOwned>(object: Stub, call: &impl Serialize) -> Result<T, Fault> {
    let mut asked = RequestInit::new();
    asked
        .with_method(Method::Post)
        .with_body(Some(serde_json::to_string(call)?.into()));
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

/// The other end, in the object: reads what it is asked.
pub async fn asked<T: DeserializeOwned>(request: &mut Request) -> Result<T, Fault> {
    if let Some(call) = request.headers().get(CALL)? {
        let call = Base64UrlUnpadded::decode_vec(&call).unwrap_or_default();
        return Ok(serde_json::from_slice(&call)?);
    }
    let body = read(request.stream()?, LARGEST).await?;
    Ok(serde_json::from_slice(&body.unwrap_or_default())?)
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
