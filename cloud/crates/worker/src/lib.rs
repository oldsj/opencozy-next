//! OpenCozy's Worker. Cloudflare serves the web app's files by itself. Every request for `/api`, `/mcp`,
//! `/signin` and `/.well-known` comes in here, and whatever isn't a file.
mod access_token;
mod ai;
mod answer;
mod apple;
mod connector;
mod crash;
mod device_page;
mod directory;
mod door;
mod fault;
mod feed;
mod front;
mod google;
mod household;
mod limit;
mod objects;
mod page;
mod pairing;
mod runtime;
mod seal;
mod settings;
mod signin;
mod store;

use answer::Answer;
use connector::Noted;
use fault::{Fault, refuse};
use front::Done;
use worker::{Env, Request, Response, ResponseBody, ResponseBuilder};

/// The name people see (`build.rs`). Not for what a device or a stored text knows by its exact words: AGENTS.md, "The name".
const APP_NAME: &str = env!("APP_NAME");

/// What every answer carries. The web app's files have the same in `web/public/_headers`.
const SAFE: [(&str, &str); 9] = [
    (
        "Content-Security-Policy",
        "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'; require-trusted-types-for 'script'",
    ),
    (
        "Strict-Transport-Security",
        "max-age=63072000; includeSubDomains",
    ),
    ("X-Content-Type-Options", "nosniff"),
    ("X-Frame-Options", "DENY"),
    ("Referrer-Policy", "strict-origin-when-cross-origin"),
    ("Cross-Origin-Opener-Policy", "same-origin"),
    ("Cross-Origin-Resource-Policy", "same-origin"),
    (
        "Permissions-Policy",
        "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
    ),
    ("Cache-Control", "no-store"),
];

// `event` writes code that logs the text of an error. There is none: `answer` makes a response of every fault.
#[expect(clippy::disallowed_macros, reason = "the code that `event` writes")]
mod entry {
    use worker::{Context, Env, Request, Response, Result, event};

    #[event(fetch)]
    async fn fetch(mut request: Request, env: Env, _: Context) -> Result<Response> {
        crate::answer(&mut request, &env)
            .await
            .map_err(|_| "no answer".into())
    }
}

async fn answer(request: &mut Request, env: &Env) -> Result<Response, Fault> {
    let started = runtime::now_ms();
    let path = request.path();
    let get = request.inner().method() == "GET";
    if get && page::is_one(&path) && our_host(request, env)? {
        let response = page::open(request, env).await?;
        log("page", response.status_code(), started, None, None);
        return Ok(response);
    }
    let mut done = Done::default();
    let (name, mut response, code) = if path == "/signin" && get && our_host(request, env)? {
        let (response, code) = signin::enter(request, env).await?;
        ("signin", response, code.map(str::to_owned))
    } else if path == "/device/session" && get && our_host(request, env)? {
        let (response, code) = device_page::enter(request, env).await?;
        ("device-page", response, code.map(str::to_owned))
    } else if path == connector::PATH && our_host(request, env)? {
        let mut noted = Noted::default();
        let answer = connector::answer(request, env, &mut noted).await;
        let answer = answer.unwrap_or_else(Answer::from);
        let code = answer.code.clone().or_else(|| noted.code());
        let mut response = respond(answer, Vec::new(), None)?;
        safe(&mut response)?;
        let status = response.status_code();
        log(
            &noted.name(),
            status,
            started,
            code.as_deref(),
            Some(noted.sizes),
        );
        return Ok(response);
    } else {
        let answer = if !our_host(request, env)? {
            refuse(421, "wrong_host", "Nobody lives at this address.")
        } else if path.starts_with("/api/") {
            front::api(request, env, &mut done).await
        } else {
            refuse(404, "not_found", "Not found.")
        };
        let answer = answer.unwrap_or_else(Answer::from);
        if let Some(socket) = done.socket {
            log("openLive", answer.status, started, None, None);
            return Ok(socket); // its headers can't be changed
        }
        let code = answer.code.clone();
        let name = done
            .operation
            .map_or("none", |operation| operation.rule().id);
        (name, respond(answer, done.cookies, done.file)?, code)
    };
    safe(&mut response)?;
    log(name, response.status_code(), started, code.as_deref(), None);
    Ok(response)
}

fn safe(response: &mut Response) -> Result<(), Fault> {
    for (name, value) in SAFE {
        response.headers_mut().set(name, value)?;
    }
    Ok(())
}

fn respond(
    answer: Answer,
    cookies: Vec<String>,
    file: Option<ResponseBody>,
) -> Result<Response, Fault> {
    let mut response = ResponseBuilder::new().with_status(answer.status);
    if answer.status == 401 {
        response = response.with_header("WWW-Authenticate", "Bearer realm=\"opencozy\"")?;
    }
    if matches!(answer.status, 429 | 503) {
        response = response.with_header("Retry-After", "60")?;
    }
    if answer.replayed {
        response = response.with_header("Idempotent-Replayed", "true")?;
    }
    if let Some(to) = answer.to {
        response = response.with_header("Location", &to)?;
    }
    let response = if let Some((name, file)) = answer.file.zip(file) {
        let (_, time) = name.split_once('/').unwrap_or_default();
        response
            .with_header("Content-Type", "application/octet-stream")?
            .with_header("X-OpenCozy-Backup", &name)?
            .with_header("X-OpenCozy-Backup-Time", time)?
            .body(file)
    } else if let Some(words) = answer.words {
        response
            .with_header("Content-Type", "text/plain; charset=utf-8")?
            .fixed(words.into_bytes())
    } else if let Some(json) = answer.json {
        response
            .with_header("Content-Type", "application/json")?
            .fixed(json.into_bytes())
    } else {
        response.empty()
    };
    for cookie in answer.cookie.into_iter().chain(cookies) {
        response.headers().append("Set-Cookie", &cookie)?;
    }
    Ok(response)
}

/// Whether this Worker is asked under its own name. Without a setting it answers nobody.
fn our_host(request: &Request, env: &Env) -> Result<bool, Fault> {
    let url = request.url()?;
    let asked = url.host_str().map(|host| match url.port() {
        Some(port) => format!("{host}:{port}"),
        None => host.to_owned(),
    });
    Ok(asked.is_some() && asked == settings::host(env))
}

/// The one line for each request. An operation and a code are names from our own lists, so nothing a
/// person wrote is ever in it. `sizes` are the bytes in and out of a message from Claude.
#[expect(clippy::disallowed_macros, reason = "the one line for each request")]
fn log(
    operation: &str,
    status: u16,
    started: i64,
    code: Option<&str>,
    sizes: Option<(usize, usize)>,
) {
    let ms = runtime::now_ms() - started;
    let code = code.unwrap_or("-");
    let sizes = sizes.map_or(String::new(), |(took, gave)| format!(" {took}B {gave}B"));
    worker::console_log!("{operation} {status} {ms}ms {code}{sizes}");
}
