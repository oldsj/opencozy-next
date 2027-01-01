//! One fixed destination. A cursor can change only a query parameter.
//! No redirect handling, system proxy, request logging or error text.
use std::sync::Arc;
use std::time::{Duration, SystemTime};

use http_body_util::{BodyExt, Empty, Limited};
use hyper::body::Bytes;
use hyper::client::conn::http1;
use hyper::header::{AUTHORIZATION, HOST, HeaderValue, RETRY_AFTER};
use hyper::{Request, StatusCode};
use hyper_util::rt::TokioIo;
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use serde::Deserialize;
use serde::de::DeserializeOwned;
use tokio::io::{AsyncRead, AsyncWrite};
use tokio::net::TcpStream;
use tokio::task::JoinSet;
use tokio::time::timeout;
use tokio_rustls::TlsConnector;
use tokio_rustls::rustls::{ClientConfig, RootCertStore, crypto::aws_lc_rs, pki_types::ServerName};

const HOSTNAME: &str = "api.todoist.com";
const MAX_PAGE: usize = 2 * 1024 * 1024;
const MAX_REQUESTS: usize = 100;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum FailureKind {
    Token,
    Parent,
    #[default]
    Service,
}

#[derive(Debug, Default)]
pub struct Failed {
    pub kind: FailureKind,
    pub retry_after: Duration,
}

pub type Result<T> = std::result::Result<T, Failed>;

pub struct Todoist {
    token: HeaderValue,
    tls: TlsConnector,
    #[cfg(test)]
    pub pretend: Option<std::net::SocketAddr>,
}

impl Todoist {
    pub fn new(token: HeaderValue) -> std::result::Result<Self, &'static str> {
        let roots = RootCertStore::from_iter(webpki_roots::TLS_SERVER_ROOTS.iter().cloned());
        let tls = ClientConfig::builder_with_provider(Arc::new(aws_lc_rs::default_provider()))
            .with_safe_default_protocol_versions()
            .map_err(|_| "Can't start TLS.")?
            .with_root_certificates(roots)
            .with_no_client_auth();
        Ok(Self {
            token,
            tls: TlsConnector::from(Arc::new(tls)),
            #[cfg(test)]
            pretend: None,
        })
    }

    pub fn round(&self) -> Round<'_> {
        Round {
            api: self,
            left: MAX_REQUESTS,
        }
    }

    async fn get(&self, path: &str) -> Result<Bytes> {
        #[cfg(test)]
        if let Some(address) = self.pretend {
            let stream = TcpStream::connect(address).await.map_err(failed)?;
            return self.read(stream, path).await;
        }
        let name = ServerName::try_from(HOSTNAME).map_err(failed)?;
        let socket = TcpStream::connect((HOSTNAME, 443)).await.map_err(failed)?;
        let stream = self.tls.connect(name, socket).await.map_err(failed)?;
        self.read(stream, path).await
    }

    async fn read(
        &self,
        stream: impl AsyncRead + AsyncWrite + Unpin + Send + 'static,
        path: &str,
    ) -> Result<Bytes> {
        let request = Request::get(path)
            .header(HOST, HOSTNAME)
            .header(AUTHORIZATION, self.token.clone())
            .header("accept", "application/json")
            .header("connection", "close")
            .body(Empty::<Bytes>::new())
            .map_err(failed)?;
        let (mut sender, connection) = http1::Builder::new()
            .max_buf_size(16 * 1024)
            .handshake(TokioIo::new(stream))
            .await
            .map_err(failed)?;
        // Drop the socket with the request, including on a timeout.
        let mut driver = JoinSet::new();
        driver.spawn(connection);
        let reply = sender.send_request(request).await.map_err(failed)?;
        if reply.status() != StatusCode::OK {
            let kind = match reply.status() {
                StatusCode::UNAUTHORIZED | StatusCode::FORBIDDEN => FailureKind::Token,
                _ => FailureKind::Service,
            };
            let wait = reply
                .headers()
                .get(RETRY_AFTER)
                .and_then(|v| v.to_str().ok())
                .and_then(retry_after)
                .unwrap_or_default();
            // Todoist can also put the delay in an error body, on any status.
            let body = timeout(
                Duration::from_secs(2),
                Limited::new(reply.into_body(), 16 * 1024).collect(),
            )
            .await;
            let extra = body
                .ok()
                .and_then(|r| r.ok())
                .and_then(|b| serde_json::from_slice::<serde_json::Value>(&b.to_bytes()).ok())
                .and_then(|e| e.pointer("/error_extra/retry_after")?.as_u64())
                .map(Duration::from_secs)
                .unwrap_or_default();
            return Err(Failed {
                kind,
                retry_after: wait.max(extra),
            });
        }
        Ok(Limited::new(reply.into_body(), MAX_PAGE)
            .collect()
            .await
            .map_err(failed)?
            .to_bytes())
    }
}

fn failed<T>(_: T) -> Failed {
    Failed::default()
}

fn retry_after(value: &str) -> Option<Duration> {
    if let Ok(seconds) = value.parse() {
        return Some(Duration::from_secs(seconds));
    }
    httpdate::parse_http_date(value)
        .ok()?
        .duration_since(SystemTime::now())
        .ok()
}

#[derive(Deserialize)]
struct Page<T> {
    #[serde(alias = "items")]
    results: Vec<T>,
    next_cursor: Option<String>,
}

pub struct Round<'a> {
    api: &'a Todoist,
    left: usize,
}

impl Round<'_> {
    pub async fn each<T: DeserializeOwned>(
        &mut self,
        query: &str,
        mut take: impl FnMut(T) -> Result<()>,
    ) -> Result<()> {
        let mut path = query.to_owned();
        loop {
            self.left = self.left.checked_sub(1).ok_or_else(Failed::default)?;
            let bytes = timeout(Duration::from_secs(15), self.api.get(&path))
                .await
                .map_err(failed)??;
            let page: Page<T> = serde_json::from_slice(&bytes).map_err(failed)?;
            if page.results.len() > 200 {
                return Err(Failed::default());
            }
            for row in page.results {
                take(row)?;
            }
            let Some(cursor) = page.next_cursor.filter(|c| !c.is_empty()) else {
                return Ok(());
            };
            if cursor.len() > 2048 {
                return Err(Failed::default());
            }
            path = format!(
                "{query}&cursor={}",
                utf8_percent_encode(&cursor, NON_ALPHANUMERIC)
            );
        }
    }
}
