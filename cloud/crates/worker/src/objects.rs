//! Asking our own objects, the Directory and the households.
use crate::{directory, fault::Fault, household, runtime::read};
use serde::{Serialize, de::DeserializeOwned};
use worker::{Env, Method, ObjectNamespace, Request, RequestInit, Response, ResponseBuilder, Stub};

/// The most one of these calls may carry: a body of the contract's largest size, as text in JSON.
const LARGEST: usize = 8 << 20;

pub async fn directory<T: DeserializeOwned>(env: &Env, call: &directory::Call) -> Result<T, Fault> {
    ask(named(env, "DIRECTORY", "directory")?, call).await
}

/// `store` is the household's object, as the Directory has it.
pub async fn household<T: DeserializeOwned>(
    env: &Env,
    store: &str,
    call: &household::Call,
) -> Result<T, Fault> {
    ask(named(env, "HOUSEHOLD", store)?, call).await
}

#[expect(clippy::disallowed_methods, reason = "for the two above only")]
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
    if answer.status_code() != 200 {
        return Err(Fault::Broken); // it has logged why
    }
    Ok(serde_json::from_str(&answer.text().await?)?)
}

/// The other end, in the object: reads what it is asked.
pub async fn asked<T: DeserializeOwned>(request: &mut Request) -> Result<T, Fault> {
    let body = read(request.stream()?, LARGEST).await?;
    Ok(serde_json::from_slice(&body.unwrap_or_default())?)
}

/// What the object answers. A refusal is part of `T`; a fault here is ours.
pub fn answer<T: Serialize>(done: Result<T, Fault>) -> worker::Result<Response> {
    let json = done.and_then(|value| Ok(serde_json::to_string(&value)?));
    match json {
        Ok(json) => Ok(ResponseBuilder::new().fixed(json.into_bytes())),
        Err(_) => Ok(ResponseBuilder::new().with_status(500).empty()),
    }
}
