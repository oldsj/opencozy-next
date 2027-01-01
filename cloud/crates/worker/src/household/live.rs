//! Live updates: what the open screens hear when something changed. A message names what to fetch
//! again and never says what it is now. The runtime keeps the sockets while the household sleeps, and
//! answers their `ping` by itself.
use super::{credentials::Caller, line};
use crate::fault::Fault;
use rules::Moment;
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;
use worker::{Response, State, WebSocket, WebSocketPair, WebSocketRequestResponsePair};

/// The topics of `openLive` in the contract.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
#[allow(dead_code, reason = "the areas come one by one")]
pub enum Topic {
    Household,
    Children,
    Credentials,
    /// Points and rewards too.
    Today,
    Tv,
    Calendar,
    Meals,
    /// A home tile.
    Home,
    Views,
}

impl Topic {
    /// What a wall screen needs to hear of it: the scope with which it may fetch what changed.
    const fn scope(self) -> Option<&'static str> {
        match self {
            Self::Household | Self::Children | Self::Today | Self::Views => Some("today"),
            Self::Tv => Some("tv"),
            Self::Calendar => Some("calendar"),
            Self::Meals => Some("meals"),
            Self::Home => Some("home"),
            Self::Credentials => None, // only parents may see those
        }
    }
}

/// Something that changed.
#[derive(PartialEq, Eq)]
pub struct Told {
    pub topic: Topic,
    pub child: Option<Uuid>,
    /// The credentials that may know of it. `None` is everybody who may fetch it.
    pub only: Option<Vec<Uuid>>,
}

/// The most open sockets of one credential, such as a parent's session with many tabs. A screen that
/// lost its connection comes back before the old one is known to be dead, so the oldest makes room.
const SOCKETS: usize = 20;
/// "Policy violation": the socket's own credential has ended, or it did what it may not.
const OUT: u16 = 1008;

/// Whose socket this is. The runtime keeps it with the socket.
#[derive(Serialize, Deserialize)]
struct Listener {
    since: i64,
    until: Option<i64>,
    /// Of a wall screen. Everybody else hears everything.
    scopes: Option<Vec<String>>,
}

/// Nobody wakes up for a `ping`.
pub fn answer_pings(state: &State) {
    if let Ok(pair) = WebSocketRequestResponsePair::new("ping", "pong") {
        state.set_websocket_auto_response(&pair);
    }
}

pub fn open(state: &State, caller: &Caller, at: Moment) -> Result<Response, Fault> {
    let whose = caller.id.to_string();
    let mut open = state.get_websockets_with_tag(&whose);
    open.sort_by_key(|socket| listener(socket).map(|listener| listener.since));
    let too_many = (open.len() + 1).saturating_sub(SOCKETS);
    open.iter().take(too_many).for_each(hang_up);

    let WebSocketPair { client, server } = WebSocketPair::new()?;
    server.serialize_attachment(Listener {
        since: at.0,
        until: caller.until,
        scopes: caller.is_wall().then(|| caller.scopes.clone()),
    })?;
    state.accept_websocket_with_tags(&server, &[&whose]);
    Ok(Response::from_websocket(client)?)
}

fn listener(socket: &WebSocket) -> Option<Listener> {
    socket.deserialize_attachment().ok().flatten()
}

/// One that is closing already doesn't mind.
pub fn hang_up(socket: &WebSocket) {
    let _ = socket.close(Some(OUT), Some("no longer open to you"));
}

/// Closes every socket of these credentials.
pub fn end(state: &State, credentials: &[Uuid]) {
    for credential in credentials {
        let theirs = state.get_websockets_with_tag(&credential.to_string());
        theirs.iter().for_each(hang_up);
    }
}

pub fn tell(state: &State, told: &[Told], at: Moment) {
    let mut messages: Vec<(Topic, String, Option<Vec<String>>)> = Vec::new();
    for Told { topic, child, only } in told {
        let message = match child {
            Some(child) => json!({"topic": topic, "childId": child}),
            None => json!({"topic": topic}),
        };
        let only = only
            .as_ref()
            .map(|only| only.iter().map(Uuid::to_string).collect());
        let message = (*topic, message.to_string(), only);
        if !messages.contains(&message) {
            messages.push(message);
        }
    }
    if messages.is_empty() {
        return;
    }
    for socket in state.get_websockets() {
        let whose = state.get_tags(&socket);
        if line::is_one(&whose) {
            continue; // the house hears something else
        }
        let now = |listener: &Listener| listener.until.is_none_or(|until| until > at.0);
        let Some(Listener { scopes, .. }) = listener(&socket).filter(now) else {
            hang_up(&socket);
            continue;
        };
        for (topic, message, only) in &messages {
            let may_know = only
                .as_ref()
                .is_none_or(|only| whose.iter().any(|whose| only.contains(whose)));
            let hears = may_know
                && scopes.as_ref().is_none_or(|scopes| {
                    let needs = topic.scope();
                    needs.is_some_and(|needs| scopes.iter().any(|scope| scope == needs))
                });
            if hears {
                let _ = socket.send_with_str(message); // one that is just closing
            }
        }
    }
}
