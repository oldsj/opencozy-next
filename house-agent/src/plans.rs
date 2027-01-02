//! Exactly one read, to the configured local program. No screen headers or
//! query, and no upstream headers, error messages or unfamiliar fields back.
#[path = "../plans/src/wire.rs"]
mod wire;

use std::net::{Ipv4Addr, SocketAddrV4};
use std::time::Duration;

use hyper::body::Bytes;
use hyper::{Request, StatusCode};

use crate::http::{self, Answer, MISSING, Problem};
use crate::{Agent, upstream};
use wire::{MAX_BYTES, Plans};

const AWAY: Problem = Problem(
    StatusCode::BAD_GATEWAY,
    "no_answer",
    "Plans aren't available right now.",
);

impl Agent {
    pub async fn plans(&self) -> Result<Answer, Problem> {
        let source = self.settings.plans.as_ref().ok_or(MISSING)?;
        let address = SocketAddrV4::new(Ipv4Addr::LOCALHOST, source.port);
        let reply = upstream::send(
            address,
            Request::get("/plans"),
            Bytes::new(),
            Duration::from_secs(3),
        )
        .await
        .ok_or(AWAY)?;
        if reply.response.status() != StatusCode::OK
            || http::single(reply.response.headers(), "content-type") != Some("application/json")
        {
            return Err(AWAY);
        }
        let bytes = reply.bytes(MAX_BYTES).await.ok_or(AWAY)?;
        let plans: Plans = serde_json::from_slice(&bytes).map_err(|_| AWAY)?;
        let clean = serde_json::to_vec(&plans).map_err(|_| AWAY)?;
        if clean.len() > MAX_BYTES || self.key.appears_in(&clean) {
            return Err(AWAY);
        }
        Ok(http::fixed("application/json", clean))
    }
}
