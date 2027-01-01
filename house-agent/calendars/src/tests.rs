//! Against a pretend iCloud and a pretend server on 127.0.0.1, with a made-up family's calendars. Only here may
//! an address have no TLS, and only here may Apple be somewhere else (`web.rs`, `Apple::allows`).
#![allow(clippy::panic, clippy::indexing_slicing)]

use std::fs::{self, Permissions};
use std::io::{BufRead, BufReader, Read, Write};
use std::net::TcpListener;
use std::os::unix::fs::PermissionsExt;
use std::path::PathBuf;
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use jiff::Timestamp;
use serde_json::{Value, json};
use uuid::Uuid;

use crate::apple::Apple;
use crate::rounds::Rounds;
use crate::settings::Settings;
use crate::web::{Address, Trouble};

const PASSWORD: &str = "abcd-efgh-ijkl-mnop";
const KEY: &str = "ocz_made-up-key";
/// A Wednesday. Four days later the clocks in New York go forward.
const NOW: &str = "2027-03-10T17:00:00Z";
const MINUTE: Duration = Duration::from_secs(60);

#[derive(Clone)]
struct Asked {
    what: String,
    head: String,
    body: String,
}

/// Status, headers, body.
type Said = (u16, String, String);
type Answers = Box<dyn FnMut(&Asked) -> Said + Send>;

/// Someone at the other end. It writes down what it is asked.
struct Pretend {
    address: String,
    asked: Arc<Mutex<Vec<Asked>>>,
    answers: Arc<Mutex<Answers>>,
}

impl Pretend {
    fn new(answers: impl FnMut(&Asked) -> Said + Send + 'static) -> Self {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let address = format!("http://{}", listener.local_addr().unwrap());
        let asked = Arc::new(Mutex::new(Vec::new()));
        let answers: Arc<Mutex<Answers>> = Arc::new(Mutex::new(Box::new(answers)));
        let (writes, says) = (asked.clone(), answers.clone());
        std::thread::spawn(move || {
            for stream in listener.incoming() {
                let mut stream = BufReader::new(stream.unwrap());
                let (mut what, mut head) = (String::new(), String::new());
                stream.read_line(&mut what).unwrap();
                while !head.ends_with("\r\n\r\n") && stream.read_line(&mut head).unwrap() > 2 {}
                let length = head.to_ascii_lowercase();
                let length = length.split("content-length: ").nth(1).unwrap();
                let mut body = vec![0; length.lines().next().unwrap().parse().unwrap()];
                stream.read_exact(&mut body).unwrap();
                let one = Asked {
                    what: what.trim().trim_end_matches(" HTTP/1.1").into(),
                    head,
                    body: String::from_utf8(body).unwrap(),
                };
                let (status, headers, body) = (says.lock().unwrap())(&one);
                writes.lock().unwrap().push(one);
                let length = body.len();
                let text = format!(
                    "HTTP/1.1 {status} Said\r\n{headers}Content-Length: {length}\r\nConnection: close\r\n\r\n{body}"
                );
                stream.get_mut().write_all(text.as_bytes()).unwrap();
            }
        });
        Self {
            address,
            asked,
            answers,
        }
    }

    fn now(&self, answers: impl FnMut(&Asked) -> Said + Send + 'static) {
        *self.answers.lock().unwrap() = Box::new(answers);
    }

    /// What it was asked since the last time.
    fn heard(&self) -> Vec<Asked> {
        std::mem::take(&mut self.asked.lock().unwrap())
    }

    fn lines(&self) -> Vec<String> {
        self.heard().into_iter().map(|one| one.what).collect()
    }
}

fn many(inside: &str) -> Said {
    let text = format!(
        r#"<?xml version="1.0"?><multistatus xmlns="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav">{inside}</multistatus>"#
    );
    (207, String::new(), text)
}

fn one(href: &str, property: &str) -> String {
    format!(
        "<response><href>{href}</href><propstat><prop>{property}</prop><status>HTTP/1.1 200 OK</status></propstat></response>"
    )
}

fn file(href: &str, lines: &str) -> String {
    let lines = lines.replace('\n', "\r\n");
    let data =
        format!("BEGIN:VCALENDAR\r\nBEGIN:VEVENT\r\n{lines}\r\nEND:VEVENT\r\nEND:VCALENDAR\r\n");
    one(
        href,
        &format!("<C:calendar-data><![CDATA[{data}]]></C:calendar-data>"),
    )
}

const LESSON: &str = "UID:lesson-of-olive@example.test
DTSTART;TZID=America/New_York:20270105T170000
DTEND;TZID=America/New_York:20270105T180000
RRULE:FREQ=WEEKLY
SUMMARY:Swimming
LOCATION:The lake
DESCRIPTION:Bring a hat
ATTENDEE:mailto:ash@example.test";
const CAMP: &str = "UID:camp\nDTSTART;VALUE=DATE:20270312\nDTEND;VALUE=DATE:20270314\nSUMMARY:Camp";
const SECRET: &str =
    "UID:secret\nDTSTART:20270311T150000Z\nDTEND:20270311T160000Z\nCLASS:PRIVATE\nSUMMARY:Surprise";

/// A made-up account: a calendar "Maple family" with three events, and "Harbor club" with one.
fn icloud(asked: &Asked) -> Said {
    match asked.what.as_str() {
        "PROPFIND /" => (301, "Location: /start/\r\n".into(), String::new()),
        "PROPFIND /start/" => many(&one(
            "/",
            "<current-user-principal><href>/7/me/</href></current-user-principal>",
        )),
        "PROPFIND /7/me/" => many(&one(
            "/7/me/",
            "<C:calendar-home-set><href>/7/calendars/</href></C:calendar-home-set>",
        )),
        "PROPFIND /7/calendars/" => {
            let calendar = |href: &str, name: &str, kind: &str| {
                one(
                    href,
                    &format!(
                        r#"<resourcetype><collection/><C:calendar/></resourcetype><displayname>{name}</displayname><C:supported-calendar-component-set><C:comp name="{kind}"/></C:supported-calendar-component-set>"#
                    ),
                )
            };
            many(
                &[
                    one(
                        "/7/calendars/",
                        "<resourcetype><collection/></resourcetype>",
                    ),
                    calendar("/7/calendars/maple/", "Maple family", "VEVENT"),
                    calendar("/7/calendars/tasks/", "Reminders", "VTODO"),
                    calendar("/7/calendars/harbor/", "Harbor\u{85} &amp; club", "VEVENT"),
                ]
                .concat(),
            )
        }
        // One comes without what is in it, and is asked for again by its name.
        "REPORT /7/calendars/maple/" if asked.body.contains("multiget") => {
            assert!(
                asked
                    .body
                    .contains("<D:href>/7/calendars/maple/camp.ics</D:href>")
            );
            many(&file("/7/calendars/maple/camp.ics", CAMP))
        }
        "REPORT /7/calendars/maple/" => {
            assert!(
                asked
                    .body
                    .contains(r#"start="20270308T050000Z" end="20270421T040000Z""#)
            );
            let camp = one("/7/calendars/maple/camp.ics", "<getetag>1</getetag>");
            many(&[file("/a.ics", LESSON), camp, file("/b.ics", SECRET)].concat())
        }
        "REPORT /7/calendars/harbor/" => many(&file("/c.ics", CAMP)),
        what => panic!("{what}"),
    }
}

/// The program at home with its settings, and everything around it.
struct Home {
    apple: Pretend,
    server: Pretend,
    log: Arc<Mutex<Vec<String>>>,
    folder: PathBuf,
    began: Instant,
}

impl Home {
    fn new() -> Self {
        let folder = std::env::temp_dir().join(format!("calendars-{}", Uuid::new_v4()));
        fs::create_dir(&folder).unwrap();
        let home = Self {
            apple: Pretend::new(icloud),
            server: Pretend::new(|_| (204, String::new(), String::new())),
            log: Arc::default(),
            folder,
            began: Instant::now(),
        };
        home.secret("password", PASSWORD, 0o600);
        home.secret("key", KEY, 0o600);
        home
    }

    fn secret(&self, name: &str, text: &str, mode: u32) {
        let file = self.folder.join(name);
        fs::write(&file, format!("{text}\n")).unwrap();
        fs::set_permissions(file, Permissions::from_mode(mode)).unwrap();
    }

    fn settings(&self, server: &str, calendars: &[(&str, &str)]) -> Settings {
        let calendars = calendars.iter().map(|(name, key)| {
            json!({"calendar": format!("{}/7/calendars/{name}/", self.apple.address), "key": key})
        });
        let text = json!({
            "server": server, "apple_id": "olive@example.test", "password_file": "password",
            "key_file": "key", "time_zone": "America/New_York", "calendars": calendars.collect::<Vec<_>>(),
        });
        let file = self.folder.join("settings.json");
        fs::write(&file, text.to_string()).unwrap();
        Settings::load(&file).unwrap()
    }

    fn account(&self, settings: &Settings) -> Apple {
        let start = Address::read(&self.apple.address).unwrap();
        Apple::at(start, settings.apple().unwrap())
    }

    fn rounds(&self, settings: &Settings) -> Rounds {
        let log = self.log.clone();
        let say = Box::new(move |line| log.lock().unwrap().push(line));
        Rounds::new(settings, self.account(settings), self.began, say).unwrap()
    }

    fn both(&self) -> Rounds {
        self.rounds(&self.settings(
            &self.server.address,
            &[("maple", "family"), ("harbor", "club")],
        ))
    }

    /// The round so many minutes after the start.
    fn pass(&self, rounds: &mut Rounds, minutes: u32) {
        rounds.round(NOW.parse().unwrap(), self.began + MINUTE * minutes);
    }

    /// What the server got, by the calendar's key.
    fn sent(&self) -> Vec<(String, Value)> {
        let all = self.server.heard().into_iter().map(|one| {
            assert_eq!(one.what, "POST /api/house/calendar");
            assert!(one.head.contains(&format!("Bearer {KEY}\r\n")));
            let body: Value = serde_json::from_str(&one.body).unwrap();
            (body["calendar"].as_str().unwrap().to_owned(), body)
        });
        all.collect()
    }

    fn keys(&self) -> Vec<String> {
        self.sent().into_iter().map(|(key, _)| key).collect()
    }
}

impl Drop for Home {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.folder);
    }
}

#[test]
fn finds_the_calendars_that_have_events() {
    let home = Home::new();
    let all = home
        .account(&home.settings("https://a.example.test", &[]))
        .find()
        .unwrap();
    let all: Vec<_> = all
        .iter()
        .map(|one| (one.name.as_str(), one.address.to_string()))
        .collect();
    let at = |name: &str| format!("{}/7/calendars/{name}/", home.apple.address);
    assert_eq!(
        all,
        [
            ("Maple family", at("maple")),
            ("Harbor\u{85} & club", at("harbor"))
        ]
    );
}

#[test]
fn sends_what_is_on_and_again_only_when_it_has_to() {
    let home = Home::new();
    let mut rounds = home.both();
    home.pass(&mut rounds, 0);
    let sent = home.sent();
    assert_eq!(sent.len(), 2);
    let (_, maple) = &sent[0];
    let uid = |id: &str| Uuid::new_v5(&Uuid::NAMESPACE_OID, id.as_bytes()).to_string();
    let lesson = uid("lesson-of-olive@example.test");
    // At 5 PM each Tuesday, which is another time in UTC once the clocks have changed.
    let mut timed: Vec<_> = [
        ("2027-03-09T22", "2027-03-09T23"), ("2027-03-16T21", "2027-03-16T22"), ("2027-03-23T21", "2027-03-23T22"),
        ("2027-03-30T21", "2027-03-30T22"), ("2027-04-06T21", "2027-04-06T22"), ("2027-04-13T21", "2027-04-13T22"),
    ]
    .map(|(start, end)| json!({"uid": lesson, "title": "Swimming", "start": format!("{start}:00:00Z"), "end": format!("{end}:00:00Z")}))
    .into();
    timed.push(json!({"uid": uid("secret"), "start": "2027-03-11T15:00:00Z", "end": "2027-03-11T16:00:00Z"}));
    timed.sort_by_key(|one| (one["uid"].to_string(), one["start"].to_string()));
    // And nothing else: no place, no note, no guest, and no title of what is private.
    let whole = json!({
        "calendar": "family", "from": "2027-03-09", "to": "2027-04-20", "timed": timed,
        "allDay": [{"uid": uid("camp"), "title": "Camp", "start": "2027-03-12", "end": "2027-03-14"}],
    });
    assert_eq!(*maple, whole);

    for minutes in [14, 15, 30, 45] {
        home.pass(&mut rounds, minutes);
    }
    assert!(home.sent().is_empty(), "nothing new");
    home.pass(&mut rounds, 60);
    assert_eq!(home.keys(), ["family", "club"], "an hour is over");
    // Nothing on is news too, when Apple says so.
    home.apple.now(|asked| {
        if asked.what.contains("harbor") {
            many("")
        } else {
            icloud(asked)
        }
    });
    home.pass(&mut rounds, 75);
    let sent = home.sent();
    assert_eq!((sent.len(), &sent[0].1["allDay"]), (1, &json!([])));
}

#[test]
fn the_password_goes_nowhere_but_to_apple() {
    let home = Home::new();
    let other = Pretend::new(|_| many(""));
    let to = other.address.clone();
    home.apple
        .now(move |_| (302, format!("Location: {to}/7/me/\r\n"), String::new()));
    let mut rounds = home.both();
    home.pass(&mut rounds, 0);
    assert_eq!(home.keys(), [""; 0]);
    let account = home.account(&home.settings("https://a.example.test", &[]));
    assert_eq!(account.find().err(), Some(Trouble::Elsewhere));
    // The same for an address inside an answer.
    let to = other.address.clone();
    home.apple.now(move |_| {
        many(&one(
            "/",
            &format!("<current-user-principal><href>{to}/me/</href></current-user-principal>"),
        ))
    });
    assert_eq!(account.find().err(), Some(Trouble::Elsewhere));
    assert_eq!(other.lines(), [""; 0]);

    let apple = |text: &str| Address::read(text).is_some_and(|address| account.allows(&address));
    assert!(apple("https://p42-caldav.icloud.com:443/7/calendars/"));
    for address in [
        "http://caldav.icloud.com/",
        "https://icloud.com.example.test/",
        "https://noticloud.com/",
        "https://noticloud.com/",
        "https://caldav.icloud.com@example.test/",
        "https://example.test#.icloud.com/",
        "https://example.test?.icloud.com/",
        "https://caldav.icloud.com:8443/",
        "https://example.test\\.icloud.com/",
        "//caldav.icloud.com/",
    ] {
        assert!(!apple(address), "{address}");
    }
}

#[test]
fn a_refused_password_is_tried_once() {
    let home = Home::new();
    home.apple.now(|_| (401, String::new(), String::new()));
    let mut rounds = home.both();
    for minutes in [0, 15, 60, 6000] {
        home.pass(&mut rounds, minutes);
    }
    assert_eq!(
        home.apple.lines(),
        ["REPORT /7/calendars/maple/"],
        "the other calendar has the same password"
    );
    assert_eq!(rounds.wait(home.began), None);
    assert_eq!((home.keys().len(), home.log.lock().unwrap().len()), (0, 1));
}

#[test]
fn a_calendar_that_fails_sends_nothing_and_stops_nobody() {
    let home = Home::new();
    let cut = "<multistatus xmlns=\"DAV:\"><response>";
    let trick = "<!DOCTYPE a [<!ENTITY b \"c\">]><multistatus xmlns=\"DAV:\"/>";
    let half = file("/a.ics", LESSON).replace("END:VCALENDAR", "");
    let gone = "<response><href>/7/calendars/maple/</href><status>HTTP/1.1 507 Too much</status></response>";
    let no_file = one("/a.ics", "<getetag>1</getetag>");
    let many_days =
        (0..101).map(|n| file("/a.ics", &CAMP.replace("UID:camp", &format!("UID:{n}"))));
    let bad: Vec<Said> = vec![
        (503, String::new(), String::new()),
        (200, String::new(), "<html>Sorry</html>".into()),
        (207, String::new(), cut.into()),
        (207, String::new(), trick.into()),
        many(&half),
        many(gone),
        many(&no_file),
        many(&many_days.collect::<String>()),
    ];
    for answer in bad {
        home.apple.now(move |asked| {
            if asked.what.contains("maple") {
                answer.clone()
            } else {
                icloud(asked)
            }
        });
        home.pass(&mut home.both(), 0);
        assert_eq!(home.keys(), ["club"]);
    }

    // It is tried again after 5 minutes, 10, 20 … and when it works, all is as before.
    home.apple.now(|asked| {
        if asked.what.contains("maple") {
            (503, String::new(), String::new())
        } else {
            icloud(asked)
        }
    });
    let mut rounds = home.both();
    home.apple.heard();
    let tries = |home: &Home| {
        home.apple
            .lines()
            .iter()
            .filter(|line| line.contains("maple"))
            .count()
    };
    let times: Vec<_> = (0..=200)
        .filter(|minute| {
            home.pass(&mut rounds, *minute);
            tries(&home) > 0
        })
        .collect();
    assert_eq!(times, [0, 5, 15, 35, 75, 135, 195]);
    home.server.heard();
    home.apple.now(icloud);
    home.pass(&mut rounds, 255);
    assert!(home.keys().contains(&"family".to_owned()));

    // What the server didn't take counts as not sent.
    home.server.now(|_| (503, String::new(), String::new()));
    let mut rounds = home.both();
    home.pass(&mut rounds, 0);
    home.server.now(|_| (204, String::new(), String::new()));
    home.server.heard();
    home.pass(&mut rounds, 5);
    assert_eq!(home.keys(), ["family", "club"]);
}

#[test]
fn no_secret_and_no_title_in_the_log() {
    let home = Home::new();
    home.pass(&mut home.both(), 0);
    home.server
        .now(|asked| (422, String::new(), asked.body.clone()));
    home.pass(&mut home.both(), 0);
    for status in [503, 401] {
        home.apple
            .now(move |_| (status, String::new(), "Swimming".into()));
        home.pass(&mut home.both(), 0);
    }
    // Nobody at the other end: ureq's own words would hold the address.
    let nobody = home.settings("http://127.0.0.1:1", &[("maple", "family")]);
    home.apple.now(icloud);
    home.pass(&mut home.rounds(&nobody), 0);
    let log = home.log.lock().unwrap().join("\n");
    assert!(
        log.starts_with("calendar 1: sent 8 events\ncalendar 2: sent 1 events"),
        "{log}"
    );
    for word in [
        PASSWORD,
        KEY,
        "Basic",
        "Bearer",
        "olive",
        "127.0.0.1",
        "maple",
        "Maple",
        "family",
        "club",
        "Swimming",
        "Camp",
        "Surprise",
    ] {
        assert!(!log.contains(word), "{word} in {log}");
    }

    // A secret that others on this machine can read isn't used, and neither is the password of the whole account.
    home.secret("key", KEY, 0o644);
    home.secret("password", "hunter2", 0o600);
    assert!(nobody.server().is_err() && nobody.apple().is_err());
}

/// README.md, "Try it": a made-up calendar into our own server, `make dev`.
#[test]
#[ignore = "needs our server"]
fn into_our_own_server() {
    let home = Home::new();
    let env = |name: &str| std::env::var(name).unwrap();
    home.secret(
        "key",
        fs::read_to_string(env("KEY_FILE")).unwrap().trim(),
        0o600,
    );
    let today = Timestamp::now().strftime("%Y%m%d").to_string();
    home.apple.now(move |_| {
        let lesson = LESSON
            .replace("20270105", &today)
            .replace("WEEKLY", "DAILY;COUNT=3");
        let days = CAMP
            .replace("20270312", &today)
            .replace("\nDTEND;VALUE=DATE:20270314", "");
        let secret = SECRET.replace("20270311", &today);
        many(
            &[
                file("/a.ics", &lesson),
                file("/b.ics", &days),
                file("/c.ics", &secret),
            ]
            .concat(),
        )
    });
    let mut rounds = home.rounds(&home.settings(&env("SERVER"), &[("maple", "family")]));
    rounds.round(Timestamp::now(), home.began);
    assert_eq!(*home.log.lock().unwrap(), ["calendar 1: sent 5 events"]);
}
