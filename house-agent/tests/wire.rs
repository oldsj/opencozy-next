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
    command(dir, settings, &["settings.json"])
}

fn command(dir: &Path, settings: &Value, args: &[&str]) -> Running {
    fs::write(dir.join("settings.json"), settings.to_string()).unwrap();
    let log = File::create(dir.join("log")).unwrap();
    Running(
        Command::new(env!("CARGO_BIN_EXE_house-agent"))
            .current_dir(dir)
            .args(args)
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
        "GET /house/plans",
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

    for name in [
        "barnacle-bolt",
        "pelican-garage",
        "foghorn-alarm",
        "driftwood-door",
    ] {
        for body in [
            r#"{"state":{"on":true}}"#,
            r#"{"state":{"on":false}}"#,
            r#"{"state":{"speed":40}}"#,
        ] {
            let path = format!("PATCH /house/devices/{name}");
            assert!(answer(&path, JSON, body, 403).await.contains("not_allowed"));
        }
    }
    answer(
        "PATCH /house/devices/missing",
        JSON,
        r#"{"state":{"on":true}}"#,
        404,
    )
    .await;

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

async fn finished(mut program: Running) -> bool {
    loop {
        if let Some(status) = program.0.try_wait().unwrap() {
            return status.success();
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    }
}

async fn refused_at_startup(dir: &Path, settings: &Value) -> String {
    refused(dir, start(dir, settings)).await
}

async fn refused(dir: &Path, program: Running) -> String {
    assert!(!finished(program).await);
    let log = fs::read_to_string(dir.join("log")).unwrap();
    assert!(!log.contains(&marker()));
    log
}

/// The ID of the card for this, if the list has one.
fn card(all: &Value, entry: Value) -> Option<String> {
    let list = all.get("catalog").unwrap().as_array().unwrap();
    let same = |e: &&Value| {
        let wanted = entry.as_object().unwrap();
        wanted
            .iter()
            .all(|(field, value)| e.get(field) == Some(value))
    };
    Some(list.iter().find(same)?.get("id")?.as_str()?.to_owned())
}

// What is in a group is known once the house says it. Then the start ends.
async fn check_groups(dir: &Path, settings: &Value, house: &TcpListener) {
    for (name, kind) in [("whale-kettle", "plug"), ("barnacle-bolt", "lock")] {
        let mut wrong = settings.clone();
        *wrong.get_mut("groups").unwrap() = json!([{"label":"All","devices":["gull-fan",name]}]);
        let agent = start(dir, &wrong);
        let mut changes = accept(house, "GET /changes", true).await;
        let all = json!({"devices":[{"name":"gull-fan","kind":"fan","state":{"on":true}},
            {"name":name,"kind":kind,"state":"unknown"}]});
        let reply = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\nevent: all\ndata: {all}\n\n"
        );
        changes.write_all(reply.as_bytes()).await.unwrap();
        assert!(refused(dir, agent).await.contains("only fans and lamps"));
    }
    for devices in [json!(["pond"]), json!(["lamps"]), json!([])] {
        let mut wrong = settings.clone();
        let groups =
            json!([{"label":"lamps","devices":["gull-fan"]},{"label":"More","devices":devices}]);
        *wrong.get_mut("groups").unwrap() = groups;
        assert!(refused_at_startup(dir, &wrong).await.contains("groups"));
    }
}

async fn check_plans(plans: &TcpListener) {
    let read = async {
        let body = answer("GET /house/plans", "Cookie: from-screen\r\n", "", 200).await;
        let clean: Value = serde_json::from_str(&body).unwrap();
        assert_eq!(clean.pointer("/data/today/0/title").unwrap(), "Draw a map");
        assert_eq!(clean.pointer("/data/projects/0/minutes").unwrap(), 45);
        assert!(!body.contains("extra"));
    };
    let serve = async {
        let mut peer = accept(plans, "GET /plans", false).await;
        let data = json!({"status":"ready","last_ok":"2026-01-01T15:15:00Z","age_seconds":3,
            "stale":false,"extra":1,"data":{"start":"week","more":0,"extra":true,"overdue":[],
            "today":[{"title":"Draw a map","minute":630,"extra":1}],
            "projects":[{"name":"Guide","minutes":45,"goal_hours":3,"extra":1}]}});
        let reply = format!(
            "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nConnection: close\r\n\r\n{data}"
        );
        peer.write_all(reply.as_bytes()).await.unwrap();
    };
    tokio::join!(read, serve);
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
    let settings = json!({"key_file":"key","pages":"pages","listen":SCREEN,"catalog_file":"catalog.json",
                          "house":HOUSE,"go2rtc":CAMERAS,"cameras":example.get("cameras"),
                          "groups":[{"label":"Deck","devices":["jellyfish-lamp","gull-fan"]}]});

    fs::set_permissions(&key, Permissions::from_mode(0o600)).unwrap();
    let catalog = dir.join("catalog.json");
    let why = refused_at_startup(&dir, &settings).await;
    assert!(why.contains("no catalog") && !catalog.exists());
    assert!(finished(command(&dir, &settings, &["new-catalog", "settings.json"])).await);
    assert_eq!(
        fs::metadata(&catalog).unwrap().permissions().mode() & 0o777,
        0o600
    );
    // Only with a catalog can a start fail for these reasons. So ask for the reason.
    fs::set_permissions(&key, Permissions::from_mode(0o644)).unwrap();
    let why = refused_at_startup(&dir, &settings).await;
    assert!(why.contains("key file only you can read"));
    fs::set_permissions(&key, Permissions::from_mode(0o600)).unwrap();
    for field in ["listen", "house", "go2rtc"] {
        let mut outside = settings.clone();
        *outside.get_mut(field).unwrap() = json!("192.0.2.1:7221");
        let why = refused_at_startup(&dir, &outside).await;
        assert!(why.contains("ports on 127.0.0.1"));
    }
    let assets = dir.join("pages/assets");
    fs::create_dir(&assets).unwrap();
    fs::write(assets.join("new.format"), "example").unwrap();
    let why = refused_at_startup(&dir, &settings).await;
    assert!(why.contains("new.format"));
    fs::rename(assets.join("new.format"), assets.join("license.txt")).unwrap();
    let house = TcpListener::bind(HOUSE).await.unwrap();
    let cameras = TcpListener::bind(CAMERAS).await.unwrap();
    check_groups(&dir, &settings, &house).await;
    let agent = start(&dir, &settings);
    let mut changes = accept(&house, "GET /changes", true).await;
    changes
        .write_all(b"HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\n")
        .await
        .unwrap();
    let mut one = request("GET /house/changes", "", "").await;
    let mut two = request("GET /house/changes", "", "").await;
    let deck = json!({"is":"group","label":"Deck","devices":["gull-fan","jellyfish-lamp"]});
    let pond = json!({"is":"camera","name":"pond"});
    let mut before = Value::Null;
    for s in [&mut one, &mut two] {
        before = event(s, "all").await;
        assert_eq!(before.get("house").unwrap(), "silent");
        assert!(card(&before, pond.clone()).is_some() && card(&before, deck.clone()).is_none());
    }
    let all = json!({"devices":[
        {"name":"barnacle-bolt","kind":"lock","door":"driftwood-door","state":"locked","alert":"jammed","bolt":"may_not_hold_door","needs_a_look":["lock_failed"]},
        {"name":"gull-fan","kind":"fan","room":"Deck","door":"driftwood-door","state":{"on":true,"speed":40},"future":true},
        {"name":"pelican-garage","kind":"garage","state":"closed"},
        {"name":"foghorn-alarm","kind":"alarm","state":"closed"},
        {"name":"urchin-bolt","kind":"lock","door":"Urchin door","state":"locked"},
        {"name":"driftwood-door","kind":"door","state":"closed"},
        {"name":"jellyfish-lamp","kind":"light","state":{"on":true}}
    ]});
    changes
        .write_all(format!("event: all\r\ndata: {all}\r\n\r\n: still here\n\n").as_bytes())
        .await
        .unwrap();
    for s in [&mut one, &mut two] {
        assert_eq!(event(s, "house").await.get("house").unwrap(), "connected");
        let first = event(s, "all").await;
        assert_eq!(first.get("devices").unwrap().as_array().unwrap().len(), 7);
        assert_eq!(first.pointer("/devices/0/state").unwrap(), "locked");
        assert_eq!(card(&first, pond.clone()), card(&before, pond.clone()));
        assert!(card(&first, deck.clone()).is_some());
        assert!(card(&first, json!({"name":"barnacle-bolt"})).is_some());
        assert!(card(&first, json!({"name":"urchin-bolt"})).is_none());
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
            let fan = json!({"name":"gull-fan","kind":"fan","room":"Deck","state":{"on":true,"speed":speed}});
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
    // A device goes to a new room. That is a new list, and only that.
    let lamp = json!({"name":"jellyfish-lamp","kind":"light","room":"Loft","state":{"on":false}});
    changes
        .write_all(format!("event: device\ndata: {lamp}\n\n").as_bytes())
        .await
        .unwrap();
    let mut latest = Value::Null;
    for s in [&mut one, &mut two] {
        latest = event(s, "all").await;
        assert_eq!(latest.get("house").unwrap(), "connected");
        assert!(card(&latest, json!({"is":"room","name":"Loft"})).is_some());
        assert_eq!(latest.pointer("/devices/6/state/on").unwrap(), false);
    }
    // Something else under a name, or a lock without its sensor, is a new list
    // as well. Then all is as before, with the IDs from before.
    let plug = json!({"name":"jellyfish-lamp","kind":"plug","room":"Loft","state":{"on":false}});
    let bolt = json!({"name":"barnacle-bolt","kind":"lock","state":"locked"});
    let whole =
        json!({"name":"barnacle-bolt","kind":"lock","door":"driftwood-door","state":"locked"});
    let fan_only = json!({"is":"group","label":"Deck","devices":["gull-fan"]});
    for (device, group, door) in [
        (plug, &fan_only, true),
        (lamp, &deck, true),
        (bolt, &deck, false),
        (whole, &deck, true),
    ] {
        changes
            .write_all(format!("event: device\ndata: {device}\n\n").as_bytes())
            .await
            .unwrap();
        for s in [&mut one, &mut two] {
            let all = event(s, "all").await;
            assert_eq!(card(&all, group.clone()), card(&latest, deck.clone()));
            assert_eq!(card(&all, json!({"name":"barnacle-bolt"})).is_some(), door);
        }
    }
    // Every ID that a screen has heard is on the disk, and nobody else writes there now.
    let kept: Value = serde_json::from_slice(&fs::read(&catalog).unwrap()).unwrap();
    for entry in latest.get("catalog").unwrap().as_array().unwrap() {
        let kept = kept.as_array().unwrap();
        assert!(kept.iter().any(|k| k.get("id") == entry.get("id")));
    }
    let rename = ["rename", "camera", "pond", "lagoon", "settings.json"];
    let other = Command::new(env!("CARGO_BIN_EXE_house-agent"))
        .current_dir(&dir)
        .args(rename)
        .output()
        .unwrap();
    assert!(!other.status.success());

    check_orders(&house).await;
    check_cameras(&cameras).await;
    drop(changes);
    for s in [&mut one, &mut two] {
        let status = event(s, "house").await;
        assert_eq!(status.get("house").unwrap(), "silent");
        assert!(status.get("since").unwrap().is_string());
        let all = event(s, "all").await;
        // The list stays, and with it which sensor is on which door.
        assert_eq!(all.get("catalog"), latest.get("catalog"));
        assert_eq!(all.pointer("/devices/0/door").unwrap(), "driftwood-door");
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
    answer("GET /house/plans", "", "", 404).await;
    check_day().await;
    drop(agent);
    let left_out = "Left out of the groups, because they aren't fans or lamps: 1. \
                    Check the groups in the settings.\n";
    assert_eq!(fs::read_to_string(dir.join("log")).unwrap(), left_out);

    // A group that has worked doesn't stop a later start, and the doors stay.
    drop((one, two));
    let plans = TcpListener::bind("127.0.0.1:0").await.unwrap();
    let mut settings = settings;
    settings.as_object_mut().unwrap().insert(
        "plans".into(),
        json!({"port":plans.local_addr().unwrap().port(),"owner":"parent-1"}),
    );
    let again = start(&dir, &settings);
    let mut changes = accept(&house, "GET /changes", true).await;
    check_plans(&plans).await;
    let mut screen = request("GET /house/changes", "", "").await;
    event(&mut screen, "all").await;
    let all = all.to_string().replace("\"light\"", "\"plug\"");
    let reply = format!(
        "HTTP/1.1 200 OK\r\nContent-Type: text/event-stream\r\n\r\nevent: all\ndata: {all}\n\n"
    );
    changes.write_all(reply.as_bytes()).await.unwrap();
    assert_eq!(
        event(&mut screen, "house").await.get("house").unwrap(),
        "connected"
    );
    let all = event(&mut screen, "all").await;
    assert_eq!(card(&all, fan_only), card(&latest, deck));
    assert!(card(&all, json!({"name":"barnacle-bolt"})).is_some());
    drop(again);
    assert_eq!(fs::read_to_string(dir.join("log")).unwrap(), left_out);
    fs::remove_dir_all(dir).unwrap();
}

#[tokio::test]
async fn only_the_intended_requests_reach_the_house_and_cameras() {
    timeout(Duration::from_secs(5), run()).await.unwrap();
}
