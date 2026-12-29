use std::time::Duration;

use hyper::body::Bytes;
use hyper::header::HeaderValue;
use hyper::{Request, StatusCode};
use tokio::time::timeout;

use crate::http::{self, Answer, BUSY, MISSING, Problem};
use crate::{Agent, upstream};

const WAIT: Duration = Duration::from_secs(5);
const AWAY: Problem = Problem(
    StatusCode::BAD_GATEWAY,
    "no_answer",
    "The camera has no picture right now.",
);
const PIN: Problem = Problem(
    StatusCode::FORBIDDEN,
    "pin_needed",
    "This camera needs a PIN.",
);

impl Agent {
    pub async fn camera(
        &self,
        name: &str,
        file: &str,
        query: Option<&str>,
        connection: &http::Connection,
    ) -> Result<Answer, Problem> {
        let camera = self
            .settings
            .cameras
            .iter()
            .find(|c| c.name == name)
            .ok_or(MISSING)?;
        if camera.needs_pin {
            return Err(PIN);
        }
        if let Some(query) = query
            && !(file == "still.jpg"
                && query.strip_prefix("t=").is_some_and(|t| {
                    (1..=16).contains(&t.len()) && t.bytes().all(|b| b.is_ascii_digit())
                }))
        {
            return Err(MISSING);
        }

        // go2rtc accepts instructions in a source. Only the checked name from
        // settings enters the request, even when the caller asks for a range.
        let endpoint = match file {
            "still.jpg" => "frame.jpeg",
            "live" => "stream.mjpeg",
            _ => return Err(MISSING),
        };
        let live = file == "live";
        let slots = if live { &self.live } else { &self.stills };
        let place = slots.clone().try_acquire_owned().map_err(|_| BUSY)?;
        let request = Request::get(format!("/api/{endpoint}?src={}", camera.name));
        let mut reply = upstream::send(self.settings.go2rtc, request, Bytes::new(), WAIT)
            .await
            .ok_or(AWAY)?;
        if reply.response.status() != StatusCode::OK {
            return Err(AWAY);
        }
        let mime = http::single(reply.response.headers(), "content-type").ok_or(AWAY)?;
        if !live {
            if !mime.eq_ignore_ascii_case("image/jpeg") {
                return Err(AWAY);
            }
            let bytes = reply.bytes(5 * 1024 * 1024).await.ok_or(AWAY)?;
            if !bytes.starts_with(&[0xff, 0xd8]) || !bytes.ends_with(&[0xff, 0xd9]) {
                return Err(AWAY);
            }
            connection.hold_still(place)?;
            return Ok(http::fixed("image/jpeg", bytes));
        }

        let (kind, param) = mime.split_once(';').ok_or(AWAY)?;
        let boundary = param.trim().strip_prefix("boundary=").ok_or(AWAY)?;
        if !kind.eq_ignore_ascii_case("multipart/x-mixed-replace")
            || boundary.is_empty()
            || boundary.len() > 70
            || !boundary
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || b"-_".contains(&b))
        {
            return Err(AWAY);
        }
        let mime = HeaderValue::from_str(mime).map_err(|_| AWAY)?;
        let first = timeout(WAIT, reply.chunk())
            .await
            .ok()
            .flatten()
            .ok_or(AWAY)?;
        http::stream(mime, first, connection, |tx| async move {
            let _place = place;
            loop {
                tokio::select! {
                    _ = tx.closed() => break,
                    chunk = timeout(WAIT, reply.chunk()) => {
                        let Ok(Some(bytes)) = chunk else { break };
                        if !matches!(timeout(WAIT, tx.send(bytes)).await, Ok(Ok(()))) { break; }
                    }
                }
            }
        })
    }
}
