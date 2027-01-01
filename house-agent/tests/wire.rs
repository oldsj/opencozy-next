//! Run the binary with two pretend neighbors. No outside services or keys.
#![cfg(test)]

use std::fs::{self, File, Permissions};
use std::os::unix::fs::PermissionsExt;
use std::path::Path;
use std::process::{Child, Command};
use std::time::Duration;

use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncReadExt, AsyncWriteExt, BufReader};
use tokio::net::{TcpListener, TcpStream};
use tokio::time::timeout;

const SCREEN: &str = "127.0.0.1:7221";
const HOUSE: &str = "127.0.0.1:7222";
const CAMERAS: &str = "127.0.0.1:7223";
const ORDER: &str = "PATCH /house/devices/barnacle-bolt";
const JSON: &str = "Origin: http://127.0.0.1:7221\r\nContent-Type: application/json\r\n";

struct Running(Child);

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn start(dir: &Path, settings: &Value) -> Running {
    fs::write(dir.join("settings.json"), settings.to_string()).unwrap();
    let log = File::create(dir.join("log")).unwrap();
    Running(
        Command::new(env!("CARGO_BIN_EXE_house-agent"))
            .current_dir(dir)
            .arg("settings.json")
            .stdout(log.try_clone().unwrap())
            .stderr(log)
            .spawn()
            .unwrap(),
    )
}

fn marker() -> String {
    format!("example-{}", "x".repeat(36))
}

async fn request(verb_path: &str, headers: &str, body: &str) -> BufReader<TcpStream> {
    request_at(SCREEN, verb_path, headers, body).await
}

async fn request_at(
    host: &str,
    verb_path: &str,
    headers: &str,
    body: &str,
) -> BufReader<TcpStream> {
    let mut socket = TcpStream::connect(SCREEN).await.unwrap();
    let request = format!(
        "{verb_path} HTTP/1.1\r\nHost: {host}\r\n{headers}Content-Length: {}\r\n\r\n{body}",
        body.len()
    );
    socket.write_all(request.as_bytes()).await.unwrap();
    BufReader::new(socket)
}

async fn answer(path: &str, headers: &str, body: &str, status: u16) -> String {
    answer_at(SCREEN, path, headers, body, status).await
}

async fn answer_at(host: &str, path: &str, headers: &str, body: &str, status: u16) -> String {
    let mut socket = request_at(host, path, headers, body).await;
    let mut text = String::new();
    socket.read_to_string(&mut text).await.unwrap();
    assert!(!text.contains(&marker()));
    assert!(
        text.starts_with(&format!("HTTP/1.1 {status} ")),
        "expected {status} for {path}"
    );
    assert!(!text.to_lowercase().contains("access-control-"));
    assert!(
        text.to_ascii_lowercase()
            .contains("\r\ncross-origin-resource-policy: same-origin\r\n")
    );
    assert!(text.contains("frame-ancestors 'none'") && text.contains("nosniff"));
    // Without it the app takes the answer for a stranger's.
    assert!(
        text.to_ascii_lowercase()
            .contains("\r\nx-opencozy-house: 1\r\n")
    );
    text.split_once("\r\n\r\n").unwrap().1.to_string()
}

async fn next_line(reader: &mut BufReader<TcpStream>, prefix: &str) -> String {
    loop {
        let mut line = String::new();
        assert!(reader.read_line(&mut line).await.unwrap() > 0);
        assert!(!line.contains(&marker()));
        if let Some(rest) = line.strip_prefix(prefix) {
            return rest.trim().into();
        }
    }
}

async fn event(stream: &mut BufReader<TcpStream>, kind: &str) -> Value {
    assert_eq!(next_line(stream, "event: ").await, kind);
    serde_json::from_str(&next_line(stream, "data: ").await).unwrap()
}

async fn accept(listener: &TcpListener, path: &str, house: bool) -> BufReader<TcpStream> {
    let mut peer = BufReader::new(listener.accept().await.unwrap().0);
    let mut head = String::new();
    while !head.ends_with("\r\n\r\n") {
        assert!(peer.read_line(&mut head).await.unwrap() > 0);
    }
    assert!(head.starts_with(&format!("{path} HTTP/1.1\r\n")));
    assert_eq!(head.contains(&format!("Bearer {}", marker())), house);
    assert!(!head.contains("from-screen"));
    peer
}

async fn check_orders(house: &TcpListener) {
    let lock = r#"{"state":"locked"}"#;
    answer_at("example.test:7221", "GET /display", "", "", 403).await;
    answer_at("example.test:7221", ORDER, JSON, lock, 403).await;
    for path in [
        "GET /house/changes",
        "GET /house/cameras/pond/still.jpg",
        "GET /house/cameras/pond/live",
    ] {
        for header in [
            "Origin: http://example.test\r\n",
            "Sec-Fetch-Site: cross-site\r\n",
        ] {
            answer(path, header, "", 403).await;
        }
    }
    for headers in [
        "Content-Type: application/json\r\n",
        "Origin: http://example.test\r\nContent-Type: application/json\r\n",
        &format!("{JSON}Origin: http://example.test\r\n"),
        &format!("{JSON}Host: example.test\r\n"),
    ] {
        answer(ORDER, headers, lock, 403).await;
    }
    answer(
        ORDER,
        "Origin: http://127.0.0.1:7221\r\nContent-Type: text/plain\r\n",
        lock,
        415,
    )
    .await;
    for body in [
        r#"{"state":"unlocked"}"#,
        r#"{"st\u0061te":"un\u006cocked","ticket":"no"}"#,
        r#"{"state":{"on":true,"other":["unlocked"]}}"#,
        r#"{"state":"locked","state":"unlocked"}"#,
        r#"{"state":"unlocked","state":"locked"}"#,
        r#"{"state":"un\u006cocked","state":{"on":true}}"#,
        r#"{"state":{"unlocked":null}}"#,
        r#"{"state":"open","state":"unlocked"}"#,
    ] {
        for path in [
            ORDER,
            "PATCH /house/devices/gull-fan",
            "PATCH /house/devices/missing",
        ] {
            assert!(
                answer(path, JSON, body, 403)
                    .await
                    .contains("door_needs_app")
            );
        }
    }
    for body in [
        r#"{"state":"open"}"#,
        r#"{"state":"off"}"#,
        r#"{"state":"on"}"#,
        r#"{"st\u0061te":" \u004fpEn "}"#,
        r#"{"state":"o\u0066f","state":{"on":true}}"#,
        r#"{"state":"locked","state":"ON"}"#,
        r#"{"state":{"on":false,"other":[{"nested":"o\u006e"}]}}"#,
    ] {
        for path in [
            "PATCH /house/devices/pelican-garage",
            "PATCH /house/devices/foghorn-alarm",
            "PATCH /house/devices/jellyfish-lamp",
            "PATCH /house/devices/missing",
        ] {
            let reply = answer(path, JSON, body, 403).await;
            let error: Value = serde_json::from_str(&reply).unwrap();
            assert_eq!(error.pointer("/error/code").unwrap(), "needs_app");
        }
    }
    for body in [
        r#"{"state":"locked","pin":"no"}"#,
        r#"{"state":{"on":true,"on":false}}"#,
        r#"{"state":{"on":true,"extra":1}}"#,
        r#"{"state":{"on":true,"speed":null}}"#,
        r#"{"state":["locked"]}"#,
        r#"["locked"]"#,
        r#"{"state":"locked"}{}"#,
    ] {
        answer(ORDER, JSON, body, 400).await;
    }
    answer("POST /house/devices/barnacle-bolt/ticket", JSON, "{}", 404).await;
    answer("PATCH /house/devices/bolt%2fticket", JSON, lock, 404).await;
    answer(ORDER, JSON, &"x".repeat(1025), 413).await;

    // This must be the very first order received, and in rebuilt form.
    let pass = async {
        let mut peer = accept(house, "PATCH /devices/barnacle-bolt", true).await;
        let mut body = vec![0; lock.len()];
        peer.read_exact(&mut body).await.unwrap();
        assert_eq!(body, lock.as_bytes());
        peer.write_all(b"HTTP/1.1 204 No Content\r\n\r\n")
            .await
            .unwrap();
    };
    let headers = format!("{JSON}Authorization: from-screen\r\n");
    tokio::join!(
        pass,
        answer(ORDER, &headers, r#" { "state" : "l\u006fcked" } "#, 204)
    );

    let fail = async {
        let mut peer = accept(house, "PATCH /devices/barnacle-bolt", true).await;
        let response = format!(
            "HTTP/1.1 403 Forbidden\r\nX-Private: {}\r\n\r\n{}",
            marker(),
            marker()
        );
        peer.write_all(response.as_bytes()).await.unwrap();
    };
    let (_, denied) = tokio::join!(fail, answer(ORDER, JSON, lock, 403));
    assert!(denied.contains("not_allowed"));

    let lamp = "PATCH /house/devices/jellyfish-lamp";
    let on = r#"{"state":{"on":true}}"#;
    for _ in 0..6 {
        let change = async {
            let mut peer = accept(house, "PATCH /devices/jellyfish-lamp", true).await;
            peer.write_all(b"HTTP/1.1 204 No Content\r\n\r\n")
                .await
                .unwrap();
        };
        tokio::join!(change, answer(lamp, JSON, on, 204));
    }
    answer(lamp, JSON, on, 429).await;
    // Locking still works. Only the stable code, never the words, identifies the failure.
    for (status, code) in [
        (204, ""),
        (502, "jammed"),
        (409, "door_open"),
        (409, "replaced"),
    ] {
        let change = async {
            let mut peer = accept(house, "PATCH /devices/barnacle-bolt", true).await;
            let error = if status == 204 {
                String::new()
            } else {
                json!({"error":"unrelated words","code":code}).to_string()
            };
            peer.write_all(
                format!(
                    "HTTP/1.1 {status} Result\r\nContent-Length: {}\r\n\r\n{error}",
                    error.len()
                )
                .as_bytes(),
            )
            .await
            .unwrap();
        };
        let (_, reply) = tokio::join!(change, answer(ORDER, JSON, lock, status));
        if status != 204 {
            let result: Value = serde_json::from_str(&reply).unwrap();
            assert_eq!(result.pointer("/error/code").unwrap(), code);
        }
    }
    answer(ORDER, JSON, lock, 429).await;
}

async fn check_cameras(cameras: &TcpListener) {
    for file in ["live", "still.jpg", "still.jpg?src=pond"] {
        let route = format!("GET /house/cameras/den/{file}");
        assert!(answer(&route, "", "", 403).await.contains("pin_needed"));
    }
    for route in [
        "pond/live?src=den",
        "pond/live?t=1",
        "pond/still.jpg?t=12345678901234567",
        "pond/still.jpg?t=",
        "pond/still.jpg?t=1&t=2",
        "pond/still.jpg?t=1&src=den",
        "pond/still.jpg?t=%31",
        "pond/api/streams",
        "missing/still.jpg",
        "pond%26src=den/live",
    ] {
        answer(&format!("GET /house/cameras/{route}"), "", "", 404).await;
    }
    for suffix in ["", "?t=1", "?t=1234567890123456"] {
        let still = async {
            let mut peer = accept(cameras, "GET /api/frame.jpeg?src=pond", false).await;
            peer.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\nContent-Length: 4\r\n\r\n\xff\xd8\xff\xd9").await.unwrap();
        };
        let get = async {
            let mut peer = request(
                &format!("GET /house/cameras/pond/still.jpg{suffix}"),
                "Cookie: from-screen\r\n",
                "",
            )
            .await;
            let mut bytes = Vec::new();
            peer.read_to_end(&mut bytes).await.unwrap();
            assert!(bytes.ends_with(b"\xff\xd8\xff\xd9"));
        };
        tokio::join!(still, get);
    }
    let live = async {
        let mut peer = accept(cameras, "GET /api/stream.mjpeg?src=pond", false).await;
        peer.write_all(b"HTTP/1.1 200 OK\r\nContent-Type: multipart/x-mixed-replace; boundary=frame\r\n\r\n--frame\r\n").await.unwrap();
        assert_eq!(peer.read(&mut [0; 1]).await.unwrap(), 0);
    };
    let watch = async {
        let mut screen = request("GET /house/cameras/pond/live", "", "").await;
        next_line(&mut screen, "--frame").await;
    };
    tokio::join!(live, watch);
}

async fn check_day() {
    let session = answer("GET /api/display/session", "", "", 200).await;
    assert!(session.contains("today"));
    let meals: Value = serde_json::from_str(&answer("GET /api/meals", "", "", 200).await).unwrap();
    assert_eq!(meals.get("days").unwrap().as_array().unwrap().len(), 7);
    let day: Value = serde_json::from_str(&answer("GET /api/today", "", "", 200).await).unwrap();
    let id = day
        .pointer("/children/0/groups/0/items/0/id")
        .unwrap()
        .as_str()
        .unwrap();
    let path = format!("POST /api/today/chores/{id}/complete");
    let headers = format!("{JSON}Idempotency-Key: one-tick\r\n");
    let body =
        json!({"day":day.get("householdDay"), "childId":day.pointer("/children/0/child/id")})
            .to_string();
    let other = json!({"childId":day.pointer("/children/1/child/id")}).to_string();
    answer(&path, &headers, &other, 409).await;
    let tick = answer(&path, &headers, &body, 200).await;
    assert!(tick.contains("pending"));
    assert_eq!(answer(&path, &headers, &body, 200).await, tick);
    let updated: Value =
        serde_json::from_str(&answer("GET /api/today", "", "", 200).await).unwrap();
    assert_eq!(updated.pointer("/children/0/child/completed").unwrap(), 1);
    assert_eq!(updated.pointer("/children/1/child/completed").unwrap(), 0);
}

async fn refused_at_startup(dir: &Path, settings: &Value) {
    let mut bad = start(dir, settings);
    loop {
        if let Some(status) = bad.0.try_wait().unwrap() {
            assert!(!status.success());
            break;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
    assert!(
        !fs::read_to_string(dir.join("log"))
            .unwrap()
            .contains(&marker())
    );
}

async fn run() {
    let dir = Path::new("target").join(format!("guard-{}", std::process::id()));
    fs::create_dir_all("target").unwrap();
    fs::create_dir(&dir).unwrap();
    fs::create_dir(dir.join("pages")).unwrap();
    fs::write(dir.join("pages/index.html"), "<title>Wall</title>").unwrap();
    let key = dir.join("key");
    fs::write(&key, marker()).unwrap();
    let example: Value = serde_json::from_str(include_str!("../example.json")).unwrap();
    let settings = json!({"key_file":"key","pages":"pages","listen":SCREEN,
                          "house":HOUSE,"go2rtc":CAMERAS,"cameras":example.get("cameras")});

    fs::set_permissions(&key, Permissions::from_mode(0o644)).unwrap();
    refused_at_startup(&dir, &settings).await;
    fs::set_permissions(&key, Permissions::from_mode(0o600)).unwrap();
    let mut outside = settings.clone();
    *outside.get_mut("listen").unwrap() = json!("192.0.2.1:7221");
    refused_at_startup(&dir, &outside).await;
    let assets = dir.join("pages/assets");
    fs::create_dir(&assets).unwrap();
    fs::write(assets.join("new.format"), "example").unwrap();
    refused_at_startup(&dir, &settings).await;
    assert!(
        fs::read_to_string(dir.join("log"))
            .unwrap()
            .contains("new.format")
    );
    fs::rename(assets.join("new.format"), assets.join("license.txt")).unwrap();
    let house = TcpListener::bind(HOUSE).await.unwrap();
    let cameras = TcpListener::bind(CAMERAS).await.unwrap();
    let agent = start(&dir, &settings);
    let mut changes = accept(&house, "GET /changes", true).await;
    changes
        .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n")
        .await
        .unwrap();
    let mut one = request("GET /house/changes", "", "").await;
    let mut two = request("GET /house/changes", "", "").await;
    for s in [&mut one, &mut two] {
        assert_eq!(event(s, "all").await.get("house").unwrap(), "silent");
    }
    let all = json!({"devices":[
        {"name":"barnacle-bolt","kind":"lock","door":"driftwood-door","state":"locked","alert":"jammed","bolt":"may_not_hold_door","needs_a_look":["lock_failed"]},
        {"name":"gull-fan","kind":"fan","room":"Deck","door":"driftwood-door","state":{"on":true,"speed":40},"future":true},
        {"name":"pelican-garage","kind":"garage","state":"closed"},
        {"name":"foghorn-alarm","kind":"alarm","state":"closed"},
        {"name":"urchin-bolt","kind":"lock","door":"Urchin door","state":"locked"}
    ]});
    changes
        .write_all(format!("event: all\r\ndata: {all}\r\n\r\n: still here\n\n").as_bytes())
        .await
        .unwrap();
    for s in [&mut one, &mut two] {
        assert_eq!(event(s, "house").await.get("house").unwrap(), "connected");
        let first = event(s, "all").await;
        assert_eq!(first.get("devices").unwrap().as_array().unwrap().len(), 5);
        assert_eq!(first.pointer("/devices/0/state").unwrap(), "locked");
        // The sensor on a door, only for a lock and only by a proper name.
        assert_eq!(first.pointer("/devices/0/door").unwrap(), "driftwood-door");
        assert!(first.pointer("/devices/4/door").is_none());
        for field in ["future", "door"] {
            assert!(first.pointer(&format!("/devices/1/{field}")).is_none());
        }
        assert_eq!(first.pointer("/devices/2/state").unwrap(), "closed");
        assert_eq!(first.pointer("/devices/3/state").unwrap(), "unknown");
    }
    for (name, kind, state, expected) in [
        ("pelican-garage", "garage", "moving", "moving"),
        ("pelican-garage", "garage", "open", "open"),
        ("pelican-garage", "garage", "off", "unknown"),
        ("foghorn-alarm", "alarm", "on", "on"),
        ("foghorn-alarm", "alarm", "ringing", "ringing"),
        ("foghorn-alarm", "alarm", "open", "unknown"),
    ] {
        let device = json!({"name":name,"kind":kind,"state":state});
        changes
            .write_all(format!("event: device\ndata: {device}\n\n").as_bytes())
            .await
            .unwrap();
        for s in [&mut one, &mut two] {
            assert_eq!(event(s, "device").await.get("state").unwrap(), expected);
        }
    }
    let burst = (1..=40)
        .map(|speed| {
            let fan = json!({"name":"gull-fan","kind":"fan","state":{"on":true,"speed":speed}});
            format!("event: device\ndata: {fan}\n\n")
        })
        .collect::<String>();
    changes.write_all(burst.as_bytes()).await.unwrap();
    for s in [&mut one, &mut two] {
        for speed in 1..=40 {
            assert_eq!(
                event(s, "device").await.pointer("/state/speed").unwrap(),
                speed
            );
        }
    }
    check_orders(&house).await;
    check_cameras(&cameras).await;
    drop(changes);
    for s in [&mut one, &mut two] {
        let status = event(s, "house").await;
        assert_eq!(status.get("house").unwrap(), "silent");
        assert!(status.get("since").unwrap().is_string());
        let all = event(s, "all").await;
        for device in all.get("devices").unwrap().as_array().unwrap() {
            assert_eq!(device.get("state").unwrap(), "unknown");
            for field in ["alert", "needs_a_look", "bolt"] {
                assert!(device.get(field).is_none());
            }
        }
    }
    assert!(
        answer(ORDER, JSON, r#"{"state":"locked"}"#, 503)
            .await
            .contains("house_silent")
    );
    assert!(answer("GET /display", "", "", 200).await.contains("Wall"));
    assert_eq!(
        answer("GET /assets/license.txt", "", "", 200).await,
        "example"
    );
    answer("GET /../key", "", "", 404).await;
    check_day().await;
    drop(agent);
    assert!(fs::read(dir.join("log")).unwrap().is_empty());
    fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn only_the_intended_requests_reach_the_house_and_cameras() {
    timeout(Duration::from_secs(5), run()).await.unwrap();
}
