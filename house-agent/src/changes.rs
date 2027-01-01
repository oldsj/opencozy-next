//! One reader for the house. A subscription and its first picture of the
//! house are taken under the same lock so there is no gap between them.
use std::collections::{HashSet, VecDeque};
use std::net::IpAddr;
use std::time::Duration;

use hyper::body::Bytes;
use hyper::header::{AUTHORIZATION, HeaderValue};
use hyper::{Request, StatusCode};
use jiff::Timestamp;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::sync::{Mutex, broadcast, oneshot};
use tokio::time::{Instant, sleep, timeout_at};

use crate::http::{self, Answer, BUSY, Problem};
use crate::settings::{Camera, name_ok};
use crate::{Agent, upstream};

const SILENCE: Duration = Duration::from_secs(40);
const MAX_EVENT: usize = 256 * 1024;
const MAX_DEVICES: usize = 256;

#[derive(Default)]
pub struct Screens(Mutex<VecDeque<(IpAddr, oneshot::Sender<()>)>>);

impl Screens {
    async fn open(&self, peer: IpAddr) -> Result<oneshot::Receiver<()>, Problem> {
        let mut active = self.0.lock().await;
        active.retain(|(_, end)| !end.is_closed());
        if active.iter().filter(|(ip, _)| *ip == peer).count() >= 4
            && let Some(oldest) = active.iter().position(|(ip, _)| *ip == peer)
            && let Some((_, end)) = active.remove(oldest)
        {
            let _ = end.send(());
        }
        if active.len() >= 16 {
            return Err(BUSY);
        }
        let (end, canceled) = oneshot::channel();
        active.push_back((peer, end));
        Ok(canceled)
    }
}

#[derive(Serialize, Deserialize)]
struct Device {
    name: String,
    kind: String,
    #[serde(default)]
    label: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    room: Option<String>,
    /// The sensor on a lock's door. Only the house says it, never the room.
    #[serde(skip_serializing_if = "Option::is_none")]
    door: Option<String>,
    state: Value,
    #[serde(skip_serializing_if = "Option::is_none")]
    alert: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    needs_a_look: Option<Vec<String>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    bolt: Option<String>,
}

impl Device {
    fn prepare(&mut self, agent: &Agent) -> Option<()> {
        if !name_ok(&self.name) || agent.key.appears_in(self.label.as_bytes()) {
            return None;
        }
        // Without it a page knows nothing of the door and offers no button.
        if self.kind != "lock" || !self.door.as_deref().is_some_and(name_ok) {
            self.door = None;
        }
        if self.label.is_empty() {
            self.label = self.name.replace(['-', '_', '.'], " ");
            self.label.get_mut(..1)?.make_ascii_uppercase();
        }
        let bytes = serde_json::to_vec(self).ok()?;
        if bytes.len() > 2048 || agent.key.appears_in(&bytes) {
            return None;
        }
        let known = match self.kind.as_str() {
            "garage" => matches!(self.state.as_str(), Some("closed" | "open" | "moving")),
            "alarm" => matches!(self.state.as_str(), Some("off" | "on" | "ringing")),
            _ => true,
        };
        if !known {
            self.state = json!("unknown");
        }
        Some(())
    }

    fn forget(&mut self) {
        self.state = json!("unknown");
        self.alert = None;
        self.needs_a_look = None;
        self.bolt = None;
    }
}

#[derive(Deserialize)]
struct All {
    devices: Vec<Device>,
}

fn event(kind: &str, value: Value) -> Bytes {
    Bytes::from(format!("event: {kind}\ndata: {value}\n\n"))
}

pub struct Feed {
    // Some from startup until a complete list arrives, and during each gap.
    silent_since: Option<String>,
    devices: Vec<Device>,
    events: broadcast::Sender<Bytes>,
}

impl Feed {
    pub fn new() -> Mutex<Self> {
        Mutex::new(Self {
            silent_since: Some(Timestamp::now().to_string()),
            devices: Vec::new(),
            events: broadcast::channel(2 * MAX_DEVICES).0,
        })
    }

    pub fn silent(&self) -> bool {
        self.silent_since.is_some()
    }

    pub fn is_lock(&self, name: &str) -> bool {
        self.devices
            .iter()
            .any(|d| d.name == name && d.kind == "lock")
    }

    fn status(&self) -> &'static str {
        if self.silent() { "silent" } else { "connected" }
    }

    fn snapshot(&self, cameras: &[Camera]) -> Bytes {
        let mut rooms = Vec::new();
        for room in self
            .devices
            .iter()
            .filter_map(|d| d.room.as_ref())
            .chain(cameras.iter().map(|c| &c.room))
        {
            if !rooms.contains(&room) {
                rooms.push(room);
            }
        }
        event(
            "all",
            json!({
                "house": self.status(), "since": self.silent_since,
                "rooms": rooms, "devices": self.devices, "cameras": cameras
            }),
        )
    }

    fn announce(&self, cameras: &[Camera]) {
        let status = json!({"house":self.status(),"since":self.silent_since});
        let _ = self.events.send(event("house", status));
        let _ = self.events.send(self.snapshot(cameras));
    }

    fn lost(&mut self, cameras: &[Camera]) {
        if self.silent() {
            return;
        }
        self.silent_since = Some(Timestamp::now().to_string());
        for d in &mut self.devices {
            d.forget();
        }
        self.announce(cameras);
    }
}

impl Agent {
    pub async fn subscribe(&self, connection: &http::Connection) -> Result<Answer, Problem> {
        let mut canceled = self.screens.open(connection.peer).await?;
        let mime = HeaderValue::from_static("text/event-stream");
        let feed = self.feed.lock().await;
        let mut events = feed.events.subscribe();
        let first = feed.snapshot(&self.settings.cameras);
        drop(feed);
        http::stream(mime, first, connection, |tx| async move {
            let mut keep_alive = tokio::time::interval(Duration::from_secs(12));
            keep_alive.tick().await;
            loop {
                let bytes = tokio::select! {
                    biased;
                    _ = &mut canceled => break,
                    _ = tx.closed() => break,
                    _ = keep_alive.tick() => Bytes::from_static(b": still here\n\n"),
                    next = events.recv() => match next {
                        Ok(event) => event,
                        Err(_) => break, // missed something, start again with all
                    }
                };
                tokio::select! {
                    _ = &mut canceled => break,
                    sent = tokio::time::timeout(Duration::from_secs(3), tx.send(bytes)) => {
                        if !matches!(sent, Ok(Ok(()))) { break; }
                    }
                }
            }
        })
    }

    pub async fn follow(&self) {
        loop {
            self.listen().await;
            self.feed.lock().await.lost(&self.settings.cameras);
            sleep(Duration::from_secs(2)).await;
        }
    }

    async fn listen(&self) -> Option<()> {
        let request = Request::get("/changes")
            .header(AUTHORIZATION, self.key.bearer())
            .header("accept", "text/event-stream");
        let mut reply = upstream::send(
            self.settings.house,
            request,
            Bytes::new(),
            Duration::from_secs(5),
        )
        .await?;
        let mime = http::single(reply.response.headers(), "content-type")?
            .split(';')
            .next()?;
        if reply.response.status() != StatusCode::OK || mime.trim() != "text/event-stream" {
            return None;
        }
        let mut pending = Event::default();
        let mut line = Vec::new();
        let mut deadline = Instant::now() + SILENCE;
        loop {
            let bytes = timeout_at(deadline, reply.chunk()).await.ok()??;
            if Instant::now() >= deadline {
                return None;
            }
            for part in bytes.split_inclusive(|b| *b == b'\n') {
                if line.len() + part.len() > MAX_EVENT {
                    return None;
                }
                line.extend_from_slice(part);
                if line.last() == Some(&b'\n') {
                    deadline = Instant::now() + SILENCE;
                    let text = std::str::from_utf8(&line)
                        .ok()?
                        .trim_end_matches(['\r', '\n']);
                    if let Some(ready) = pending.line(text)? {
                        self.apply(ready).await?;
                    }
                    line.clear();
                }
            }
        }
    }

    async fn apply(&self, message: Event) -> Option<()> {
        let mut feed = self.feed.lock().await;
        match message.kind.as_str() {
            "all" => {
                let All { mut devices } = serde_json::from_str(&message.data).ok()?;
                if devices.len() > MAX_DEVICES {
                    return None;
                }
                let mut names = HashSet::new();
                for device in &mut devices {
                    device.prepare(self)?;
                    if !names.insert(&device.name) {
                        return None;
                    }
                }
                feed.devices = devices;
                feed.silent_since = None;
                feed.announce(&self.settings.cameras);
            }
            "device" if !feed.silent() => {
                let mut device: Device = serde_json::from_str(&message.data).ok()?;
                device.prepare(self)?;
                let old = feed
                    .devices
                    .iter_mut()
                    .find(|old| old.name == device.name)?;
                *old = device;
                let bytes = event("device", json!(old));
                let _ = feed.events.send(bytes);
            }
            _ => return None,
        }
        Some(())
    }
}

#[derive(Default)]
struct Event {
    kind: String,
    data: String,
}

impl Event {
    // None rejects a broken event. An empty line ends one, including after
    // several data lines. A comment is enough to restart the line clock.
    fn line(&mut self, line: &str) -> Option<Option<Self>> {
        if line.is_empty() {
            let event = std::mem::take(self);
            return Some((!event.data.is_empty()).then_some(event));
        }
        if line.starts_with(':') {
            return Some(None);
        }
        let (field, value) = line.split_once(':')?;
        let value = value.strip_prefix(' ').unwrap_or(value);
        match field {
            "event" if value.len() <= 16 => self.kind = value.into(),
            "data" if self.data.len() + value.len() <= MAX_EVENT => {
                self.data.push_str(value);
                self.data.push('\n');
            }
            _ => return None,
        }
        Some(None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::settings::{Key, Pages, Settings};
    use std::sync::Arc;
    use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
    use tokio::net::{TcpListener, TcpStream};
    use tokio::time::{advance, pause, resume, timeout};

    async fn house(listener: &TcpListener, devices: Value) -> BufReader<TcpStream> {
        let mut peer = BufReader::new(listener.accept().await.unwrap().0);
        let mut headers = String::new();
        while !headers.ends_with("\r\n\r\n") {
            assert!(peer.read_line(&mut headers).await.unwrap() > 0);
        }
        let all = json!({"devices":devices});
        let reply = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\nevent: all\ndata: {all}\n\n"
        );
        peer.write_all(reply.as_bytes()).await.unwrap();
        peer
    }

    async fn check_silence() {
        let mut settings: Settings = serde_json::from_str(include_str!("../example.json")).unwrap();
        settings.house = "127.0.0.1:7224".parse().unwrap();
        let listener = TcpListener::bind(settings.house).await.unwrap();
        let agent = Arc::new(
            Agent::new(
                settings,
                Key::parse("made-up-marker").unwrap(),
                Pages::new(),
            )
            .unwrap(),
        );
        let mut events = agent.feed.lock().await.events.subscribe();
        let reader = agent.clone();
        let follow = tokio::spawn(async move { reader.follow().await });
        let mut peer = house(
            &listener,
            json!([{"name":"gull-fan","kind":"fan","state":{"on":true,"speed":40}}]),
        )
        .await;
        events.recv().await.unwrap();
        events.recv().await.unwrap();
        peer.write_all(b"event: device\ndata: {\"name\":\"gull-fan\",\"kind\":\"fan\",\"state\":{\"on\":false,\"speed\":40}}\n\n: unfinished").await.unwrap();
        assert!(events.recv().await.unwrap().starts_with(b"event: device\n"));

        // Keep the socket open. The unfinished comment must not count as a line.
        pause();
        advance(Duration::from_secs(39)).await;
        assert!(!agent.feed.lock().await.silent());
        advance(Duration::from_millis(1010)).await;
        let lost = timeout(Duration::from_secs(1), events.recv())
            .await
            .unwrap()
            .unwrap();
        assert!(lost.starts_with(b"event: house\n"));
        let feed = agent.feed.lock().await;
        assert!(feed.silent());
        assert_eq!(feed.devices.first().unwrap().state, "unknown");
        assert_eq!(
            events.try_recv().unwrap(),
            feed.snapshot(&agent.settings.cameras)
        );
        drop(feed);

        advance(Duration::from_millis(2010)).await;
        resume();
        let mut again = house(&listener, json!([])).await;
        assert!(events.recv().await.unwrap().starts_with(b"event: house\n"));
        assert!(events.recv().await.unwrap().starts_with(b"event: all\n"));
        let feed = agent.feed.lock().await;
        assert!(!feed.silent());
        assert!(feed.devices.is_empty());
        drop(feed);
        let leak = json!({"devices":[{"name":"gull-fan","kind":"fan","state":"unknown",
            "label":"Ceiling made-up-marker fan"}]});
        again
            .write_all(format!("event: all\ndata: {leak}\n\n").as_bytes())
            .await
            .unwrap();
        for _ in 0..2 {
            let event = events.recv().await.unwrap();
            assert!(!agent.key.appears_in(&event));
        }
        assert!(agent.feed.lock().await.silent());
        follow.abort();
    }

    #[tokio::test]
    async fn forty_seconds_without_a_line_forgets_everything_until_a_new_list() {
        timeout(Duration::from_secs(50), check_silence())
            .await
            .unwrap();
    }
}
