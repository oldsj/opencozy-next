use super::*;
use serde_json::{Value, json};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};
use tokio::task::JoinHandle;

const WRONG: &str = "pretend-wrong-key";
const TITLE: &str = "A private errand";

async fn pretend(replies: Vec<(u16, Value)>) -> (Todoist, JoinHandle<Vec<String>>) {
    let listener = TcpListener::bind((Ipv4Addr::LOCALHOST, 0)).await.unwrap();
    let mut api = Todoist::new(HeaderValue::from_static("Bearer pretend-wrong-key")).unwrap();
    api.pretend = Some(listener.local_addr().unwrap());
    let task = tokio::spawn(async move {
        let mut requests = Vec::new();
        for (status, body) in replies {
            let mut peer = BufReader::new(listener.accept().await.unwrap().0);
            let mut head = String::new();
            while !head.ends_with("\r\n\r\n") {
                assert!(peer.read_line(&mut head).await.unwrap() > 0);
            }
            assert!(head.starts_with("GET /api/v1/") && head.contains(WRONG));
            requests.push(head.lines().next().unwrap().to_owned());
            let body = body.to_string();
            let reply = format!(
                "HTTP/1.1 {status} Test\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
                body.len()
            );
            peer.write_all(reply.as_bytes()).await.unwrap();
        }
        requests
    });
    (api, task)
}

fn settings() -> Settings {
    serde_json::from_str(include_str!("../example.json")).unwrap()
}

async fn week() -> (Timestamp, Data) {
    // Sunday after the spring change. Monday was still on standard time.
    let now: Timestamp = "2026-03-08T16:00:00Z".parse().unwrap();
    let (api, requests) = pretend(vec![
        (200, json!({"results":[
            {"id":"park","name":"Park exhibits"},
            {"id":"map","parent_id":"park","name":"Trail map"},
            {"id":"other","parent_id":"elsewhere","name":"Trail map"}
        ]})),
        (200, json!({"items":[
            {"project_id":"map","completed_at":"2026-03-08T13:00:00Z","duration":{"unit":"day","amount":1}},
            {"project_id":"other","completed_at":"2026-03-08T13:00:00Z","duration":{"unit":"day","amount":3}}
        ],"next_cursor":"next+page/2"})),
        (200, json!({"items":[
            {"project_id":"map","completed_at":"2026-03-02T05:00:00Z","duration":{"unit":"minute","amount":90}},
            {"project_id":"map","completed_at":"2026-03-02T04:59:59Z","duration":{"unit":"minute","amount":1}}
        ]})),
        (200, json!({"results":[{"content":TITLE,"due":{"date":"2026-03-08"}}]})),
    ]).await;
    let data = collect(api.round(), &settings(), now).await.unwrap();
    let requests = requests.await.unwrap();
    let completed = requests.get(1).unwrap();
    assert!(completed.contains(
        "/tasks/completed/by_completion_date?since=2026-03-02T05:00:00Z&until=2026-03-08T16:00:00Z"
    ));
    assert!(
        requests
            .get(2)
            .unwrap()
            .contains("&cursor=next%2Bpage%2F2 ")
    );
    (now, data)
}

#[tokio::test]
async fn counts_both_pages_from_local_monday() {
    let (_, data) = week().await;
    assert_eq!(data.projects.len(), 1);
    let project = data.projects.first().unwrap();
    assert_eq!(project.minutes, 570);
    assert_eq!(project.goal_hours, 12.0);
}

async fn refused(now: Timestamp) -> todoist::Result<Data> {
    let (api, requests) = pretend(vec![(
        401,
        json!({
            "error":format!("{WRONG} {TITLE}"), "error_extra":{"retry_after":720}
        }),
    )])
    .await;
    let result = collect(api.round(), &settings(), now).await;
    requests.await.unwrap();
    result
}

#[tokio::test]
async fn a_refused_token_and_error_body_never_reach_the_log() {
    let mut log = Vec::new();
    let (now, data) = week().await;
    let mut cache = Cache::default();
    let wait = cache.update(now, refused(now).await, &mut log);
    assert_eq!(wait, Duration::from_secs(32 * 60));

    let (api, requests) = pretend(vec![
        (403, json!({"error_extra":{"retry_after":3600}})),
        (200, json!({"results":[]})),
        (
            200,
            json!({"results":[
                {"id":"one","name":"Park exhibits"}, {"id":"two","name":"Park exhibits"}
            ]}),
        ),
        (503, json!({"error":TITLE})),
        (503, json!({"error":WRONG})),
        (429, json!({"error_extra":{"retry_after":1200}})),
    ])
    .await;
    for seconds in [3600, 1920, 1920, 240, 480, 1200] {
        let result = collect(api.round(), &settings(), now).await;
        assert_eq!(
            cache.update(now, result, &mut log),
            Duration::from_secs(seconds)
        );
    }
    requests.await.unwrap();
    assert_eq!(cache.update(now, Ok(data), &mut log), INTERVAL);
    assert_eq!(
        cache.update(now, Err(Failed::default()), &mut log),
        INTERVAL * 2
    );

    let lines = String::from_utf8(log).unwrap();
    assert!(!lines.contains(WRONG) && !lines.contains(TITLE) && !lines.contains("Park exhibits"));
    assert_eq!(
        lines.lines().collect::<Vec<_>>(),
        [
            "Todoist refused the token.",
            "The parent project is missing or has a duplicate name.",
            "No usable answer from Todoist. The service may be busy.",
            "No usable answer from Todoist. The service may be busy.",
        ]
    );
}

#[tokio::test]
async fn keeps_the_last_complete_poll_for_less_than_an_hour() {
    let (now, data) = week().await;
    let later = |seconds| now.checked_add(Duration::from_secs(seconds)).unwrap();
    let mut cache = Cache::default();
    cache.update(now, Ok(data), io::sink());
    cache.update(later(120), refused(later(120)).await, io::sink());
    let old = cache.answer(later(3599));
    assert!(matches!(
        old,
        Plans::Ready {
            stale: true,
            age_seconds: 3599,
            ..
        }
    ));
    assert!(serde_json::to_string(&old).unwrap().contains(TITLE));
    let unknown = serde_json::to_value(cache.answer(later(3600))).unwrap();
    assert_eq!(
        unknown,
        json!({"status":"unknown","last_ok":now.to_string(),"age_seconds":3600})
    );
}
