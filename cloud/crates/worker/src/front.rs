//! The path of a request for `/api`: the Worker checks what it can without a database, asks the
//! Directory where the caller belongs, and hands over to that household, which decides.
use crate::{
    answer::{Answer, nothing, ok, switched},
    directory::{self, Leads},
    door::{self, Shown},
    fault::{Fault, not_found, refuse, refused},
    household::{self, Asked, NOT_READY, not_ready, not_started, sign_in_first},
    limit, objects, pairing,
    runtime::{hash, now_ms, read},
    signin::session_cookie,
};
use api::{
    Found, Operation, Parameters,
    requests::{AuthChange, DevicesChange, DisplaysChange, PhonesChange, Request as Wanted},
    types::GetStartedAnswer,
};
use std::cell::RefCell;
use std::collections::HashMap;
use worker::{Env, Request, Response, ResponseBody, Url};

/// How long the Worker remembers where a door leads, so that callers who ask every few seconds
/// don't ask the Directory each time. The household checks the credential every time.
const REMEMBER_MS: i64 = 60 * 1000;
const REMEMBER_AT_MOST: usize = 1000;

/// What works while a household hasn't moved in, or went back: signing in, pairing with what its
/// two pages show, keys for the house, which has to be ready before the family moves, and what to take back.
const BEFORE_THE_START: &[Operation] = &[
    Operation::GetMe,
    Operation::GetSinceSwitch,
    Operation::Logout,
    Operation::PhoneSignIn,
    Operation::GetPhoneSession,
    Operation::PhoneSignOut,
    Operation::CreatePhoneWebSession,
    Operation::StartDisplayPairing,
    Operation::ClaimDisplayPairing,
    Operation::CreateDisplay,
    Operation::GetDisplaySession,
    Operation::CreateDevicePairing,
    Operation::PairDevice,
    Operation::ListChildren,
    Operation::ListDevices,
    Operation::ListDisplays,
    Operation::ListViews,
    Operation::ListCredentials,
    Operation::CreateCredential,
    Operation::RevokeCredential,
];

thread_local! {
    /// Doors and where they lead: hashes and random IDs, nothing about anybody.
    static KNOWN: RefCell<HashMap<String, (i64, Leads)>> = RefCell::new(HashMap::new());
}

/// What the Worker answers: the household's word, or its own refusal, and cookies for the browser.
#[derive(Default)]
pub struct Done {
    pub operation: Option<Operation>,
    pub cookies: Vec<String>,
    /// Live updates or the line of the house, in place of an answer.
    pub socket: Option<Response>,
    /// What is in the backup that the answer names.
    pub file: Option<ResponseBody>,
}

pub async fn api(request: &mut Request, env: &Env, done: &mut Done) -> Result<Answer, Fault> {
    let url = request.url()?;
    let path = url.path().strip_prefix("/api").unwrap_or_default();
    // The runtime's own word for it: the crate reads a method it doesn't know as GET.
    let method = request.inner().method();
    if path == "/v1" || path.starts_with("/v1/") {
        return refuse(410, "update_app", "Update the app to keep using it.");
    }
    let (operation, parameters) = match api::find(&method, path) {
        Found::Operation(operation, parameters) => (operation, parameters),
        Found::OtherMethod => {
            return refuse(405, "method_not_allowed", "That isn't possible here.");
        }
        Found::Nothing => return refuse(404, "not_found", "No such endpoint."),
    };
    done.operation = Some(operation);
    if !matches!(method.as_str(), "GET" | "HEAD") && from_another_site(request, &url)? {
        return refuse(403, "cross_origin", "Cross-origin request refused.");
    }
    let body = body(request, operation.rule().body_limit).await?;
    if operation.rule().is_public() {
        let asked = Public {
            operation,
            parameters,
            query: url.query().unwrap_or_default(),
            body: &body,
        };
        return asked.answer(request, env, done).await;
    }

    let listens = match operation {
        Operation::OpenLive | Operation::OpenHouseLine => opens_socket(request)?,
        _ => false,
    };
    if listens {
        let fits = match operation {
            Operation::OpenHouseLine => from_no_page(request)?,
            _ => from_our_page(request, &url)?,
        };
        if !fits {
            return refuse(403, "cross_origin", "Cross-origin request refused.");
        }
    }
    let mut asked = Asked {
        method,
        path: path.to_owned(),
        query: url.query().unwrap_or_default().to_owned(),
        body,
        key: request.headers().get("Idempotency-Key")?,
        shown: Shown::Token(String::new()),
        wall: None,
        network: match door::cookie(request, door::DISPLAY)? {
            Some(_) => Some(door::network(request, env)?),
            None => None,
        },
    };
    let Some(shown) = door::shown(request)? else {
        return Err(sign_in_first());
    };
    let Some(leads) = leads(request, env, shown.door()).await? else {
        return Err(sign_in_first());
    };
    if operation == Operation::GetStarted {
        // Any credential will do, also a device's ID without a signature: it is one bit.
        let started = leads.started;
        return ok(&GetStartedAnswer { started });
    }
    if !leads.started && !BEFORE_THE_START.contains(&operation) {
        return Err(not_started());
    }
    if operation == Operation::CreateDisplay {
        asked.wall = pairing::wall(request, env, &asked.body).await?;
    }
    if matches!(
        operation,
        Operation::GetHouseBackup | Operation::GetHouseTotals
    ) {
        limit::copies(&shown.door(), env).await?;
    }
    asked.shown = shown;
    if listens {
        let call = household::Call::Listen(asked);
        return match objects::listen(env, &leads.store, &call).await? {
            Ok(socket) => {
                done.socket = Some(socket);
                Ok(switched())
            }
            Err(answer) => Ok(answer),
        };
    }
    let answer: Answer =
        objects::household(env, &leads.store, &household::Call::Ask(asked)).await?;
    if let Some(name) = &answer.file {
        done.file = Some(household::open_backup(env, name).await?);
    }
    Ok(answer)
}

/// Where a door leads. A door that leads nowhere is asked for each time.
pub async fn leads(request: &Request, env: &Env, door: String) -> Result<Option<Leads>, Fault> {
    let now = now_ms();
    let fresh = |(since, _): &&(i64, Leads)| now - since < REMEMBER_MS;
    let known = KNOWN.with_borrow(|known| known.get(&door).filter(fresh).cloned());
    if let Some((_, leads)) = known {
        return Ok(Some(leads));
    }
    limit::doors(request, env).await?;
    let found = objects::directory(env, &directory::Call::Find(door.clone())).await?;
    let directory::Reply::Leads(leads) = found else {
        return Ok(None);
    };
    KNOWN.with_borrow_mut(|known| {
        if known.len() >= REMEMBER_AT_MOST {
            known.clear();
        }
        known.insert(door, (now, leads.clone()));
    });
    Ok(Some(leads))
}

/// A family has moved to another object. The Directory knows which.
pub fn forget_ways() {
    KNOWN.with_borrow_mut(HashMap::clear);
}

pub async fn body(request: &mut Request, limit: usize) -> Result<String, Fault> {
    let body = match request.stream() {
        Ok(stream) => read(stream, limit).await?,
        Err(_) => Some(Vec::new()), // there is none
    };
    let Some(body) = body else {
        return refuse(413, "too_large", "The request body is too large.");
    };
    if !body.is_empty() {
        let kind = request.headers().get("Content-Type")?.unwrap_or_default();
        if !kind.starts_with("application/json") {
            return refuse(400, "invalid_request", "The body has to be JSON.");
        }
    }
    String::from_utf8(body).map_err(|_| refused(400, "invalid_request", "The body has to be JSON."))
}

/// Whether a browser says that this comes from another site's page, which would act with the cookies
/// of whoever visits it. Programs say nothing, and have no cookies.
pub fn from_another_site(request: &Request, here: &Url) -> Result<bool, Fault> {
    let header = |name| request.headers().get(name);
    if let Some(site) = header("Sec-Fetch-Site")? {
        return Ok(site != "same-origin" && site != "none");
    }
    let origin = header("Origin")?;
    Ok(origin.is_some_and(|origin| origin != here.origin().ascii_serialization()))
}

fn opens_socket(request: &Request) -> Result<bool, Fault> {
    let upgrade = request.headers().get("Upgrade")?;
    Ok(upgrade.is_some_and(|to| to.eq_ignore_ascii_case("websocket")))
}

/// Any site's page can open a WebSocket here, and the browser sends our cookies along. So a cookie only
/// counts together with our own address. The iPhone app has a token and sends no address.
fn from_our_page(request: &Request, here: &Url) -> Result<bool, Fault> {
    let headers = request.headers();
    Ok(match headers.get("Origin")? {
        Some(origin) => origin == here.origin().ascii_serialization(),
        None => headers.get("Authorization")?.is_some(),
    })
}

/// The house is a program. Whatever only a browser sends along is a page that has no business here.
fn from_no_page(request: &Request) -> Result<bool, Fault> {
    let headers = request.headers();
    Ok(headers.get("Origin")?.is_none() && headers.get("Cookie")?.is_none())
}

/// Ends the parent's session in this browser, or the wall it was, if there is one.
pub async fn sign_out(request: &Request, env: &Env, cookie: &str) -> Result<Answer, Fault> {
    if let Some(session) = door::cookie(request, cookie)?
        && let Some(leads) = leads(request, env, session.door()).await?
    {
        let call = household::Call::SignOut(session.door());
        return objects::household(env, &leads.store, &call).await;
    }
    nothing()
}

/// The few operations that are open to everybody.
struct Public<'a> {
    operation: Operation,
    parameters: Parameters,
    query: &'a str,
    body: &'a str,
}

impl Public<'_> {
    async fn answer(self, request: &Request, env: &Env, done: &mut Done) -> Result<Answer, Fault> {
        if NOT_READY.contains(&self.operation) {
            return not_ready();
        }
        let body = self.body.as_bytes();
        let wanted = api::read(self.operation, &self.parameters, self.query, body);
        match wanted.map_err(household::invalid)? {
            Wanted::AuthChange(AuthChange::Logout) => {
                done.cookies.push(session_cookie("", 0));
                sign_out(request, env, door::SESSION).await
            }
            Wanted::DevicesChange(DevicesChange::PairDevice { body }) => {
                limit::tries(request, env).await?;
                let Some(leads) = leads(request, env, household::devices::offered(&body)?).await?
                else {
                    return Err(household::devices::unavailable());
                };
                objects::household(env, &leads.store, &household::Call::Pair(body)).await
            }
            Wanted::PhonesChange(PhonesChange::PhoneSignIn { body }) => {
                limit::tries(request, env).await?;
                let code = door::of_code(&body.code);
                let Some(leads) = leads(request, env, code.clone()).await? else {
                    return Err(household::sessions::bad_code());
                };
                let call = household::Call::Swap {
                    code,
                    challenge: hash(&body.verifier),
                    name: body.device_name,
                };
                objects::household(env, &leads.store, &call).await
            }
            Wanted::DisplaysChange(DisplaysChange::StartDisplayPairing) => {
                pairing::start(request, env, done).await
            }
            Wanted::DisplaysChange(DisplaysChange::ClaimDisplayPairing) => {
                pairing::claim(request, env, done).await
            }
            _ => Err(not_found()),
        }
    }
}
