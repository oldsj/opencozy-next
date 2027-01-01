mod collect;
mod settings;
mod todoist;
mod wire;

#[cfg(test)]
mod tests;

use std::convert::Infallible;
use std::io::{self, Write};
use std::net::{Ipv4Addr, SocketAddrV4};
use std::path::Path;
use std::process::ExitCode;
use std::sync::Arc;
use std::time::Duration;

use http_body_util::Full;
use hyper::body::{Bytes, Incoming};
use hyper::header::{self, HeaderValue};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Method, Request, Response, StatusCode};
use hyper_util::rt::TokioIo;
use jiff::Timestamp;
use tokio::net::TcpListener;
use tokio::sync::{Mutex, Semaphore};
use tokio::time::{sleep, timeout};

use collect::collect;
use settings::Settings;
use todoist::{Failed, FailureKind, Todoist};
use wire::{Data, MAX_BYTES, Plans};

const INTERVAL: Duration = Duration::from_secs(120);
const MAX_PAUSE: Duration = Duration::from_secs(32 * 60);
const HOUR: u64 = 3600;

#[derive(Default)]
struct Cache {
    last: Option<Timestamp>,
    data: Option<Data>,
    failure: Option<(FailureKind, Duration)>,
}

impl Cache {
    fn update(
        &mut self,
        now: Timestamp,
        result: todoist::Result<Data>,
        mut log: impl Write,
    ) -> Duration {
        match result {
            Ok(data) => {
                self.last = Some(now);
                self.data = Some(data);
                self.failure = None;
                INTERVAL
            }
            Err(Failed { kind, retry_after }) => {
                let previous = self.failure.filter(|(last, _)| *last == kind);
                if previous.is_none() {
                    let message = match kind {
                        FailureKind::Token => "Todoist refused the token.",
                        FailureKind::Parent => {
                            "The parent project is missing or has a duplicate name."
                        }
                        FailureKind::Service => {
                            "No usable answer from Todoist. The service may be busy."
                        }
                    };
                    let _ = writeln!(log, "{message}");
                }
                let pause = match kind {
                    FailureKind::Token | FailureKind::Parent => MAX_PAUSE,
                    FailureKind::Service => {
                        (previous.map_or(INTERVAL, |(_, delay)| delay) * 2).min(MAX_PAUSE)
                    }
                };
                self.failure = Some((kind, pause));
                retry_after.max(pause)
            }
        }
    }

    fn answer(&mut self, now: Timestamp) -> Plans {
        let Some(last) = self.last else {
            return if self.failure.is_none() {
                Plans::Loading
            } else {
                Plans::Unknown {
                    last_ok: None,
                    age_seconds: None,
                }
            };
        };
        let age = (now.as_second() - last.as_second()).max(0) as u64;
        if age < HOUR
            && let Some(data) = &self.data
        {
            return Plans::Ready {
                last_ok: last.to_string(),
                age_seconds: age,
                stale: self.failure.is_some(),
                data: data.clone(),
            };
        }
        self.data = None;
        Plans::Unknown {
            last_ok: Some(last.to_string()),
            age_seconds: Some(age),
        }
    }
}

async fn poll(settings: Settings, api: Todoist, cache: Arc<Mutex<Cache>>) {
    loop {
        let result = timeout(
            Duration::from_secs(90),
            collect(api.round(), &settings, Timestamp::now()),
        )
        .await
        .unwrap_or_else(|_| Err(Failed::default()))
        .and_then(|data| {
            // Leave room for status and time. Never replace a good answer
            // with one too large to send.
            let bytes = serde_json::to_vec(&data).map_err(|_| Failed::default())?;
            if bytes.len() > MAX_BYTES - 512 {
                return Err(Failed::default());
            }
            Ok(data)
        });
        let delay = cache
            .lock()
            .await
            .update(Timestamp::now(), result, io::stderr());
        sleep(delay).await;
    }
}

async fn answer(
    req: Request<Incoming>,
    address: SocketAddrV4,
    cache: &Mutex<Cache>,
) -> Result<Response<Full<Bytes>>, Infallible> {
    // Only the local agent should ask. It sends no browser headers.
    let headers = req.headers();
    let mut reply = Response::new(Full::default());
    if headers.get_all(header::HOST).iter().count() != 1
        || headers
            .get(header::HOST)
            .is_none_or(|h| h.as_bytes() != address.to_string().as_bytes())
        || headers.contains_key(header::ORIGIN)
        || headers.contains_key("sec-fetch-site")
    {
        *reply.status_mut() = StatusCode::FORBIDDEN;
    } else if req.method() != Method::GET || req.uri() != "/plans" {
        *reply.status_mut() = StatusCode::NOT_FOUND;
    } else {
        let plans = cache.lock().await.answer(Timestamp::now());
        match serde_json::to_vec(&plans) {
            Ok(bytes) if bytes.len() <= MAX_BYTES => {
                *reply.body_mut() = Full::new(Bytes::from(bytes));
                reply.headers_mut().insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("application/json"),
                );
            }
            _ => *reply.status_mut() = StatusCode::SERVICE_UNAVAILABLE,
        }
    }
    let headers = reply.headers_mut();
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
    headers.insert(
        "x-content-type-options",
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        "cross-origin-resource-policy",
        HeaderValue::from_static("same-origin"),
    );
    Ok(reply)
}

async fn run() -> Result<(), &'static str> {
    let args: Vec<_> = std::env::args_os().skip(1).collect();
    let [file] = args.as_slice() else {
        return Err("Usage: house-plans SETTINGS");
    };
    let (settings, token) = Settings::load(Path::new(file))?;
    let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, settings.port);
    let listener = TcpListener::bind(address)
        .await
        .map_err(|_| "Can't open the port.")?;
    let cache = Arc::new(Mutex::new(Cache::default()));
    let slots = Arc::new(Semaphore::new(8));
    let mut worker = tokio::spawn(poll(settings, Todoist::new(token)?, cache.clone()));
    loop {
        let permit = slots
            .clone()
            .acquire_owned()
            .await
            .map_err(|_| "Can't accept a request.")?;
        let (socket, _) = tokio::select! {
            _ = &mut worker => return Err("The plans reader stopped."),
            next = listener.accept() => next.map_err(|_| "Can't accept a request.")?,
        };
        let state = cache.clone();
        tokio::spawn(async move {
            let _permit = permit;
            let service = service_fn(|req| answer(req, address, &state));
            let connection = http1::Builder::new()
                .max_buf_size(16 * 1024)
                .keep_alive(false)
                .serve_connection(TokioIo::new(socket), service);
            let _ = timeout(Duration::from_secs(5), connection).await;
        });
    }
}

#[tokio::main(flavor = "current_thread")]
async fn main() -> ExitCode {
    if let Err(message) = run().await {
        eprintln!("{message}");
        return ExitCode::FAILURE;
    }
    ExitCode::SUCCESS
}
