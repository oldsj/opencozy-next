use std::convert::Infallible;
use std::net::IpAddr;
use std::pin::Pin;
use std::sync::{Arc, OnceLock};
use std::task::{Context, Poll};
use std::time::Duration;

use http_body_util::{BodyExt, Full, Limited};
use hyper::body::{Body, Bytes, Frame, Incoming, SizeHint};
use hyper::header::{self, HeaderMap, HeaderValue};
use hyper::server::conn::http1;
use hyper::service::service_fn;
use hyper::{Request, Response, StatusCode};
use hyper_util::rt::{TokioIo, TokioTimer};
use serde_json::json;
use tokio::net::TcpListener;
use tokio::sync::{OwnedSemaphorePermit, Semaphore, mpsc};
use tokio::time::{sleep, timeout};

use crate::Agent;

pub enum Content {
    Fixed(Full<Bytes>),
    Stream(mpsc::Receiver<Bytes>),
}

impl Body for Content {
    type Data = Bytes;
    type Error = Infallible;

    fn size_hint(&self) -> SizeHint {
        match self {
            Self::Fixed(body) => body.size_hint(),
            Self::Stream(..) => SizeHint::default(),
        }
    }

    fn poll_frame(
        mut self: Pin<&mut Self>,
        cx: &mut Context<'_>,
    ) -> Poll<Option<Result<Frame<Bytes>, Infallible>>> {
        match &mut *self {
            Self::Fixed(body) => Pin::new(body).poll_frame(cx),
            Self::Stream(rx) => rx
                .poll_recv(cx)
                .map(|bytes| bytes.map(|b| Ok(Frame::data(b)))),
        }
    }
}

pub type Answer = Response<Content>;

pub fn fixed(mime: &'static str, bytes: impl Into<Bytes>) -> Answer {
    let mut answer = Response::new(Content::Fixed(Full::new(bytes.into())));
    answer
        .headers_mut()
        .insert(header::CONTENT_TYPE, HeaderValue::from_static(mime));
    answer
}

pub const CONNECTIONS: usize = 56;

enum Delivery {
    Write,
    Stream(Pin<Box<dyn Future<Output = ()> + Send>>),
}

// Hyper can drop the response body while the socket is still writing it.
// Keep both permits with the connection, which serves just one request.
pub struct Connection {
    pub peer: IpAddr,
    place: OnceLock<OwnedSemaphorePermit>,
    still: OnceLock<OwnedSemaphorePermit>,
    ready: mpsc::Sender<Delivery>,
}

impl Connection {
    pub fn reserve(&self, slots: &Arc<Semaphore>) -> Result<(), Problem> {
        self.place
            .set(slots.clone().try_acquire_owned().map_err(|_| BUSY)?)
            .map_err(|_| BUSY)
    }

    pub fn hold_still(&self, place: OwnedSemaphorePermit) -> Result<(), Problem> {
        self.still.set(place).map_err(|_| BUSY)
    }
}

pub fn stream<F: Future<Output = ()> + Send + 'static>(
    mime: HeaderValue,
    first: Bytes,
    connection: &Connection,
    produce: impl FnOnce(mpsc::Sender<Bytes>) -> F,
) -> Result<Answer, Problem> {
    let (tx, rx) = mpsc::channel(1);
    tx.try_send(first).map_err(|_| BUSY)?;
    connection
        .ready
        .try_send(Delivery::Stream(Box::pin(produce(tx))))
        .map_err(|_| BUSY)?;
    let mut answer = Response::new(Content::Stream(rx));
    answer.headers_mut().insert(header::CONTENT_TYPE, mime);
    Ok(answer)
}

#[derive(Clone, Copy, Debug)]
pub struct Problem(pub StatusCode, pub &'static str, pub &'static str);

pub const MISSING: Problem = Problem(StatusCode::NOT_FOUND, "not_found", "There is no such page.");
pub const BAD: Problem = Problem(
    StatusCode::BAD_REQUEST,
    "not_understood",
    "Please check what you sent.",
);
pub const DENIED: Problem = Problem(
    StatusCode::FORBIDDEN,
    "not_allowed",
    "You can't do that here.",
);
pub const BUSY: Problem = Problem(
    StatusCode::TOO_MANY_REQUESTS,
    "ask_again",
    "Please wait a moment and try again.",
);

impl Problem {
    fn answer(self) -> Answer {
        let body = json!({"error":{"code":self.1, "message":self.2}});
        let mut response = fixed("application/json", body.to_string());
        *response.status_mut() = self.0;
        response
    }
}

pub async fn read(body: Incoming, max: usize) -> Result<Bytes, Problem> {
    match timeout(Duration::from_secs(5), Limited::new(body, max).collect()).await {
        Ok(Ok(bytes)) => Ok(bytes.to_bytes()),
        Ok(Err(_)) => Err(Problem(
            StatusCode::PAYLOAD_TOO_LARGE,
            "too_large",
            "That is too much to send.",
        )),
        Err(_) => Err(Problem(
            StatusCode::REQUEST_TIMEOUT,
            "no_answer",
            "That took too long.",
        )),
    }
}

pub fn single<'a>(headers: &'a HeaderMap, name: &str) -> Option<&'a str> {
    let mut all = headers.get_all(name).iter();
    let value = all.next()?.to_str().ok()?;
    all.next().is_none().then_some(value)
}

const CSP: &str = "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; font-src 'self'; connect-src 'self'; worker-src 'self'; manifest-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'; require-trusted-types-for 'script'";

async fn answer(
    agent: &Agent,
    request: Request<Incoming>,
    connection: &Connection,
) -> Result<Answer, Infallible> {
    let mut response = agent
        .route(request, connection)
        .await
        .unwrap_or_else(Problem::answer);
    if matches!(response.body(), Content::Fixed(_)) {
        let _ = connection.ready.try_send(Delivery::Write);
    }
    let headers = response.headers_mut();
    for (name, value) in [
        ("content-security-policy", CSP),
        ("x-content-type-options", "nosniff"),
        ("x-frame-options", "DENY"),
        ("referrer-policy", "no-referrer"),
        ("cross-origin-opener-policy", "same-origin"),
        ("cross-origin-resource-policy", "same-origin"),
        (
            "permissions-policy",
            "camera=(), microphone=(), geolocation=(), payment=(), usb=()",
        ),
        ("cache-control", "no-store"),
        // The app names a device or a camera only to whoever says this.
        ("x-opencozy-house", "1"),
    ] {
        headers.insert(name, HeaderValue::from_static(value));
    }
    Ok(response)
}

pub async fn serve(listener: TcpListener, agent: Arc<Agent>) {
    let slots = Arc::new(Semaphore::new(CONNECTIONS));
    while let Ok(place) = slots.clone().acquire_owned().await {
        let Ok((socket, peer)) = listener.accept().await else {
            sleep(Duration::from_secs(1)).await;
            continue;
        };
        let agent = agent.clone();
        tokio::spawn(async move {
            let _place = place;
            let (ready, mut started) = mpsc::channel(1);
            let state = Connection {
                peer: peer.ip(),
                ready,
                place: OnceLock::new(),
                still: OnceLock::new(),
            };
            let service = service_fn(|req| answer(&agent, req, &state));
            let connection = http1::Builder::new()
                .timer(TokioTimer::new())
                .header_read_timeout(Duration::from_secs(5))
                .max_buf_size(16 * 1024)
                .keep_alive(false)
                .serve_connection(TokioIo::new(socket), service);
            // Run each stream beside its socket. A stalled writer drops the
            // connection, and a closed screen drops its camera request.
            tokio::pin!(connection);
            tokio::select! {
                _ = timeout(Duration::from_secs(55), &mut connection) => {}
                Some(delivery) = started.recv() => match delivery {
                    Delivery::Write => {
                        let _ = timeout(Duration::from_secs(3), connection).await;
                    }
                    Delivery::Stream(producer) => tokio::select! {
                        _ = connection => {}
                        _ = producer => {}
                    },
                }
            }
        });
    }
}
