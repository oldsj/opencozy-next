mod camera;
mod changes;
mod http;
mod orders;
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

use changes::Feed;
use http::{Answer, BAD, BUSY, DENIED, MISSING, Problem, single};
use settings::{Key, Pages, Settings, name_ok};
use wall::{Call, Wall};

struct Agent {
    settings: Settings,
    key: Key,
    pages: Pages,
    wall: Mutex<Wall>,
    feed: Mutex<Feed>,
    orders: Mutex<VecDeque<Instant>>,
    screens: Arc<Semaphore>,
    live: Arc<Semaphore>,
    stills: Arc<Semaphore>,
}

impl Agent {
    fn load(file: &Path) -> Result<Self, &'static str> {
        let settings = Settings::load(file)?;
        let key = Key::load(&settings.key_file).ok_or("Use a key file only you can read.")?;
        let pages = settings::pages(&settings.pages, &key).ok_or("Check the folder of pages.")?;
        Self::new(settings, key, pages)
    }

    fn new(settings: Settings, key: Key, pages: Pages) -> Result<Self, &'static str> {
        let wall = Wall::example().ok_or("Can't read the example day.")?;
        Ok(Self {
            settings,
            key,
            pages,
            wall: Mutex::new(wall),
            feed: Feed::new(),
            orders: Mutex::new(VecDeque::new()),
            screens: Arc::new(Semaphore::new(16)),
            live: Arc::new(Semaphore::new(4)),
            stills: Arc::new(Semaphore::new(8)),
        })
    }

    async fn check_rate(&self) -> Result<(), Problem> {
        let mut times = self.orders.lock().await;
        let now = Instant::now();
        times.retain(|t| now.duration_since(*t) < Duration::from_secs(5));
        if times.len() >= 6 {
            return Err(BUSY);
        }
        times.push_back(now);
        Ok(())
    }

    fn guard(&self, method: &Method, headers: &HeaderMap) -> Result<(), Problem> {
        // The one configured address is also the only browser origin.
        let host = self.settings.listen.to_string();
        let origin = format!("http://{host}");
        if single(headers, "host") != Some(&host)
            || (headers.contains_key("origin") && single(headers, "origin") != Some(&origin))
            || single(headers, "sec-fetch-site").is_some_and(|s| s != "same-origin" && s != "none")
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

    async fn route(&self, req: Request<Incoming>, start: http::Start) -> Result<Answer, Problem> {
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
        let query = head.uri.query().is_some();
        match (&head.method, parts.as_slice()) {
            (&Method::GET, ["", "house", "cameras", name, file]) => {
                self.camera(name, file, query, start).await
            }
            _ if query => Err(MISSING),
            (&Method::GET, ["", "house", "changes"]) => self.subscribe(start).await,
            (&Method::PATCH, ["", "house", "devices", name]) if name_ok(name) => {
                self.order(name, &http::read(body, 1024).await?).await
            }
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
                self.check_rate().await?;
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

async fn run() -> Result<(), &'static str> {
    let file = std::env::args_os()
        .nth(1)
        .ok_or("Give the settings file.")?;
    let agent = Arc::new(Agent::load(Path::new(&file))?);
    let listener = TcpListener::bind(agent.settings.listen)
        .await
        .map_err(|_| "Can't open the port.")?;
    tokio::select! {
        _ = agent.follow() => Err("The house connection stopped."),
        _ = http::serve(listener, agent.clone()) => Err("The screen connection stopped."),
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
