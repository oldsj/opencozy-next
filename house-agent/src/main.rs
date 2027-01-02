mod camera;
mod catalog;
mod changes;
mod http;
mod orders;
mod plans;
mod settings;
mod upstream;
mod wall;

use std::collections::VecDeque;
use std::path::Path;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use hyper::body::Incoming;
use hyper::header::HeaderMap;
use hyper::{Method, Request, StatusCode};
use tokio::net::TcpListener;
use tokio::sync::{Mutex, Semaphore};
use tokio::time::Instant;

use catalog::Catalog;
use changes::{Feed, Screens};
use http::{Answer, BAD, BUSY, DENIED, MISSING, Problem, single};
use settings::{Key, Pages, Settings, name_ok};
use wall::{Call, Wall};

struct Agent {
    settings: Settings,
    key: Key,
    pages: Pages,
    wall: Mutex<Wall>,
    feed: Mutex<Feed>,
    locks: Allowance,
    controls: Allowance,
    ticks: Allowance,
    screens: Screens,
    ordinary: Arc<Semaphore>,
    changes: Arc<Semaphore>,
    live: Arc<Semaphore>,
    stills: Arc<Semaphore>,
}

#[derive(Default)]
struct Allowance(Mutex<VecDeque<Instant>>);

impl Allowance {
    async fn take(&self) -> Result<(), Problem> {
        let mut times = self.0.lock().await;
        let now = Instant::now();
        times.retain(|t| now.duration_since(*t) < Duration::from_secs(5));
        if times.len() >= 6 {
            return Err(BUSY);
        }
        times.push_back(now);
        Ok(())
    }
}

impl Agent {
    fn load(file: &Path) -> Result<Self, String> {
        let settings = Settings::load(file)?;
        let key = Key::load(&settings.key_file).ok_or("Use a key file only you can read.")?;
        let pages = settings::pages(&settings.pages, &key)?;
        let catalog = Catalog::load(&settings.catalog_file)?;
        Self::new(settings, key, pages, catalog)
    }

    fn new(settings: Settings, key: Key, pages: Pages, catalog: Catalog) -> Result<Self, String> {
        let wall = Wall::example().ok_or("Can't read the example day.")?;
        let feed = Feed::new(catalog, &settings)?;
        Ok(Self {
            settings,
            key,
            pages,
            wall: Mutex::new(wall),
            feed,
            locks: Allowance::default(),
            controls: Allowance::default(),
            ticks: Allowance::default(),
            screens: Screens::default(),
            // The last eight places are for lock orders alone.
            ordinary: Arc::new(Semaphore::new(http::CONNECTIONS - 16)),
            changes: Arc::new(Semaphore::new(8)),
            live: Arc::new(Semaphore::new(4)),
            stills: Arc::new(Semaphore::new(8)),
        })
    }

    fn guard(&self, method: &Method, headers: &HeaderMap) -> Result<(), Problem> {
        // The one configured address is also the only browser origin.
        let host = self.settings.listen.to_string();
        let origin = format!("http://{host}");
        if single(headers, "host") != Some(&host)
            || (headers.contains_key("origin") && single(headers, "origin") != Some(&origin))
            || (headers.contains_key("sec-fetch-site")
                && !matches!(
                    single(headers, "sec-fetch-site"),
                    Some("same-origin" | "none")
                ))
        {
            return Err(DENIED);
        }
        if method != Method::GET {
            if single(headers, "origin") != Some(&origin) {
                return Err(DENIED);
            }
            let mut mime = single(headers, "content-type")
                .unwrap_or_default()
                .split(';');
            if !mime
                .next()
                .is_some_and(|s| s.trim().eq_ignore_ascii_case("application/json"))
                || mime
                    .next()
                    .is_some_and(|s| !s.trim().eq_ignore_ascii_case("charset=utf-8"))
                || mime.next().is_some()
                || headers.contains_key("content-encoding")
            {
                return Err(Problem(
                    StatusCode::UNSUPPORTED_MEDIA_TYPE,
                    "not_understood",
                    "Please send JSON.",
                ));
            }
        }
        Ok(())
    }

    async fn route(
        &self,
        req: Request<Incoming>,
        connection: &http::Connection,
    ) -> Result<Answer, Problem> {
        let (head, body) = req.into_parts();
        self.guard(&head.method, &head.headers)?;
        if head.uri.authority().is_some()
            || head.uri.scheme().is_some()
            || head.uri.path().len() > 512
        {
            return Err(MISSING);
        }
        let path = head.uri.path();
        let parts: Vec<_> = path.split('/').collect();
        let query = head.uri.query();
        if let (&Method::PATCH, ["", "house", "devices", name]) = (&head.method, parts.as_slice())
            && query.is_none()
            && name_ok(name)
        {
            let body = http::read(body, 1024).await?;
            return self.order(name, &body, connection).await;
        }
        connection.reserve(&self.ordinary)?;
        match (&head.method, parts.as_slice()) {
            (&Method::GET, ["", "house", "cameras", name, file]) => {
                self.camera(name, file, query, connection).await
            }
            _ if query.is_some() => Err(MISSING),
            (&Method::GET, ["", "house", "plans"]) => self.plans().await,
            (&Method::GET, ["", "house", "changes"]) => self.subscribe(connection).await,
            (&Method::GET, ["", "api", "display", "session"]) => {
                self.wall.lock().await.answer(Call::Session)
            }
            (&Method::GET, ["", "api", "today"]) => self.wall.lock().await.answer(Call::Today),
            (&Method::GET, ["", "api", "meals"]) => self.wall.lock().await.answer(Call::Meals),
            (&Method::POST, ["", "api", "today", "chores", chore, "complete"])
                if name_ok(chore) =>
            {
                let key = single(&head.headers, "idempotency-key")
                    .filter(|k| {
                        (1..=128).contains(&k.len()) && k.bytes().all(|b| b.is_ascii_graphic())
                    })
                    .ok_or(BAD)?;
                let body = http::read(body, 256).await?;
                self.ticks.take().await?;
                self.wall.lock().await.answer(Call::Tick {
                    chore: chore.to_string(),
                    key: key.to_owned(),
                    body,
                })
            }
            (&Method::GET, _) => {
                let (mime, bytes) = self.pages.get(path).ok_or(MISSING)?;
                Ok(http::fixed(mime, bytes.clone()))
            }
            _ => Err(MISSING),
        }
    }
}

const USAGE: &str = "Usage:
  house-agent SETTINGS
  house-agent new-catalog SETTINGS
  house-agent rename device|room|camera|group OLD NEW SETTINGS";

async fn run() -> Result<(), String> {
    let args: Result<Vec<_>, _> = std::env::args_os()
        .skip(1)
        .map(std::ffi::OsString::into_string)
        .collect();
    let args = args.map_err(|_| USAGE)?;
    let args: Vec<_> = args.iter().map(String::as_str).collect();
    match args.as_slice() {
        ["new-catalog", file] => {
            let settings = Settings::load(Path::new(file))?;
            Catalog::first(&settings.catalog_file)?;
            Ok(())
        }
        [
            "rename",
            is @ ("device" | "room" | "camera" | "group"),
            old,
            new,
            file,
        ] => {
            let settings = Settings::load(Path::new(file))?;
            Catalog::load(&settings.catalog_file)?.rename(is, old, new)?;
            Ok(())
        }
        [file] => work(Path::new(file)).await,
        _ => Err(USAGE.into()),
    }
}

async fn work(file: &Path) -> Result<(), String> {
    let agent = Arc::new(Agent::load(file)?);
    let listener = TcpListener::bind(agent.settings.listen)
        .await
        .map_err(|_| "Can't open the port.")?;
    tokio::select! {
        why = agent.follow() => Err(why.into()),
        _ = http::serve(listener, agent.clone()) => Err("The screen connection stopped.".into()),
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    match run().await {
        Ok(()) => ExitCode::SUCCESS,
        Err(message) => {
            eprintln!("{message}");
            ExitCode::FAILURE
        }
    }
}
