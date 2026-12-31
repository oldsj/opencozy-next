//! One HTTP/1 request to one configured socket. No proxy, redirects or caller headers.
use std::net::SocketAddrV4;
use std::time::Duration;

use http_body_util::{BodyExt, Full, Limited};
use hyper::Response;
use hyper::body::{Bytes, Incoming};
use hyper::client::conn::http1;
use hyper::header::{CONNECTION, HOST};
use hyper_util::rt::TokioIo;
use tokio::net::TcpStream;
use tokio::task::JoinHandle;
use tokio::time::timeout;

pub struct Reply {
    pub response: Response<Incoming>,
    _driver: Driver,
}

// Includes the time spent waiting for headers. Dropping a pending request or a
// live picture always stops the task that owns the socket.
struct Driver(JoinHandle<Result<(), hyper::Error>>);

impl Drop for Driver {
    fn drop(&mut self) {
        self.0.abort();
    }
}

pub async fn send(
    address: SocketAddrV4,
    request: hyper::http::request::Builder,
    body: Bytes,
    within: Duration,
) -> Option<Reply> {
    timeout(within, async {
        let socket = TcpStream::connect(address).await.ok()?;
        let (mut sender, connection) = http1::Builder::new()
            .max_buf_size(16 * 1024)
            .handshake(TokioIo::new(socket))
            .await
            .ok()?;
        let driver = Driver(tokio::spawn(connection));
        let request = request
            .header(HOST, address.to_string())
            .header(CONNECTION, "close")
            .body(Full::new(body))
            .ok()?;
        let response = sender.send_request(request).await.ok()?;
        Some(Reply {
            response,
            _driver: driver,
        })
    })
    .await
    .ok()?
}

impl Reply {
    pub async fn bytes(self, max: usize) -> Option<Bytes> {
        let body = Limited::new(self.response.into_body(), max);
        Some(
            timeout(Duration::from_secs(5), body.collect())
                .await
                .ok()?
                .ok()?
                .to_bytes(),
        )
    }

    pub async fn chunk(&mut self) -> Option<Bytes> {
        while let Some(frame) = self.response.body_mut().frame().await {
            if let Ok(data) = frame.ok()?.into_data()
                && !data.is_empty()
            {
                return Some(data);
            }
        }
        None
    }
}
