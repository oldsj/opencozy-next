//! What a client of each generation sends, and what comes back.
#![allow(clippy::indexing_slicing, clippy::panic)]
use crate::{About, Headers, Message, Reply, read};
use serde_json::{Value, json};

fn about() -> About {
    About {
        name: "invented",
        version: "1",
        instructions: "Ask.",
        tools: vec![json!({ "name": "week", "inputSchema": { "type": "object" } })],
    }
}

fn message(method: &str, params: Value) -> Value {
    json!({ "jsonrpc": "2.0", "id": 7, "method": method, "params": params })
}

/// As a client of the newest version sends it.
fn newest(method: &str, mut params: Value) -> Message {
    params["_meta"] = json!({
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
    });
    let headers = Headers {
        version: Some("2026-07-28"),
        method: Some(method),
        name: params["name"].as_str(),
    };
    let body = message(method, params.clone()).to_string();
    read(headers, body.as_bytes(), &about())
}

fn older(version: Option<&str>, method: &str, params: Value) -> Message {
    let headers = Headers {
        version,
        ..Headers::default()
    };
    read(
        headers,
        message(method, params).to_string().as_bytes(),
        &about(),
    )
}

fn done(message: Message) -> (u16, Value) {
    match message {
        Message::Done(Reply { status, body }) => (status, body.unwrap_or_default()),
        other => panic!("{other:?}"),
    }
}

#[test]
fn a_client_of_the_newest_version() {
    let (status, found) = done(newest("server/discover", json!({})));
    assert_eq!((status, &found["id"]), (200, &json!(7)));
    let result = &found["result"];
    assert_eq!(result["supportedVersions"][0], "2026-07-28");
    assert_eq!(result["resultType"], "complete");
    assert_eq!(result["instructions"], "Ask.");
    let from = &result["_meta"]["io.modelcontextprotocol/serverInfo"];
    assert_eq!(*from, json!({ "name": "invented", "version": "1" }));

    let (_, listed) = done(newest("tools/list", json!({})));
    assert_eq!(listed["result"]["tools"][0]["name"], "week");
    assert!(listed["result"]["ttlMs"].is_u64() && listed["result"]["cacheScope"] == "public");

    let used = newest(
        "tools/call",
        json!({ "name": "week", "arguments": { "a": 1 } }),
    );
    let Message::Use { tool, sent, asked } = used else {
        panic!()
    };
    assert_eq!((tool.as_str(), sent), ("week", json!({ "a": 1 })));
    let answer = asked.answer(&json!({ "left": 2 })).body.unwrap_or_default();
    assert_eq!(answer["result"]["content"][0]["text"], r#"{"left":2}"#);
    assert_eq!(answer["result"]["isError"], false);
    assert_eq!(answer["result"]["resultType"], "complete");

    // Nothing from before is left in it.
    for method in ["initialize", "ping", "prompts/list"] {
        let (status, refused) = done(newest(method, json!({})));
        assert_eq!((status, &refused["error"]["code"]), (404, &json!(-32601)));
    }
}

#[test]
fn an_older_client() {
    for (wanted, given) in [
        ("2025-06-18", "2025-06-18"),
        ("2025-03-26", "2025-11-25"),
        ("2024-11-05", "2025-11-25"),
        ("2099-01-01", "2025-11-25"),
    ] {
        let params = json!({ "protocolVersion": wanted, "capabilities": {} });
        let (status, begun) = done(older(None, "initialize", params));
        assert_eq!(
            (status, &begun["result"]["protocolVersion"]),
            (200, &json!(given))
        );
        assert_eq!(begun["result"]["serverInfo"]["name"], "invented");
    }
    let told = json!({ "jsonrpc": "2.0", "method": "notifications/initialized" }).to_string();
    let (status, nothing) = done(read(Headers::default(), told.as_bytes(), &about()));
    assert_eq!((status, nothing), (202, Value::Null));
    for version in [None, Some("2025-06-18"), Some("2025-11-25")] {
        let (_, listed) = done(older(version, "tools/list", json!({})));
        let tools = json!([{ "name": "week", "inputSchema": { "type": "object" } }]);
        assert_eq!(listed["result"], json!({ "tools": tools }));
        let used = older(version, "tools/call", json!({ "name": "week" }));
        let Message::Use { sent, asked, .. } = used else {
            panic!()
        };
        assert_eq!(sent, json!({}));
        let wrong = asked.wrong("Not a day.").body.unwrap_or_default();
        let content = json!([{ "type": "text", "text": "Not a day." }]);
        assert_eq!(
            wrong["result"],
            json!({ "content": content, "isError": true })
        );
    }
    let (_, pinged) = done(older(None, "ping", json!({})));
    assert_eq!(pinged["result"], json!({}));
}

#[test]
fn what_does_not_fit_is_refused() {
    let code = |message| {
        let (status, body) = done(message);
        (status, body["error"]["code"].as_i64().unwrap_or_default())
    };
    let raw = |text: &str| code(read(Headers::default(), text.as_bytes(), &about()));
    assert_eq!(raw("{"), (400, -32700));
    assert_eq!(raw("[]"), (400, -32600));
    assert_eq!(raw(r#"{"id": 1, "method": "ping"}"#), (400, -32600));
    assert_eq!(
        raw(r#"{"jsonrpc": "2.0", "id": null, "method": "ping"}"#),
        (400, -32600)
    );
    assert_eq!(
        code(older(Some("1999-01-01"), "ping", json!({}))),
        (400, -32022)
    );
    assert_eq!(
        code(older(None, "tools/call", json!({ "name": "month" }))),
        (200, -32602)
    );

    // The headers say something else than the message, or nothing.
    let params = json!({ "name": "week", "_meta": {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
    }});
    let body = message("tools/call", params).to_string();
    let good = Headers {
        version: Some("2026-07-28"),
        method: Some("tools/call"),
        name: Some("week"),
    };
    let with = |headers| read(headers, body.as_bytes(), &about());
    assert!(matches!(with(good), Message::Use { .. }));
    for headers in [
        Headers {
            version: None,
            ..good
        },
        Headers {
            version: Some("2025-11-25"),
            ..good
        },
        Headers {
            method: Some("tools/list"),
            ..good
        },
        Headers {
            method: None,
            ..good
        },
        Headers {
            name: Some("today"),
            ..good
        },
        Headers { name: None, ..good },
    ] {
        assert_eq!(code(with(headers)), (400, -32020));
    }
    // The newest version says what the client can do, in each message.
    let bare = message("tools/list", json!({})).to_string();
    let headers = Headers {
        version: Some("2026-07-28"),
        method: Some("tools/list"),
        name: None,
    };
    assert_eq!(
        code(read(headers, bare.as_bytes(), &about())),
        (400, -32602)
    );
}

/// What isn't in the copies in the other apps.
#[test]
fn as_the_protocol_says_and_the_first_copy_did_not() {
    // MCP has no null for an `id`: a client that checks its types couldn't read the reason.
    for text in [
        "{",
        "[]",
        r#"{"jsonrpc": "2.0", "id": null, "method": "ping"}"#,
    ] {
        let (_, body) = done(read(Headers::default(), text.as_bytes(), &about()));
        assert!(body.get("id").is_none() && body["error"]["code"].is_i64());
    }
    let params = json!({ "name": "week", "arguments": null, "_meta": {
        "io.modelcontextprotocol/protocolVersion": "2026-07-28",
        "io.modelcontextprotocol/clientCapabilities": {},
    }});
    let body = message("tools/call", params).to_string();
    let named = |name| {
        let headers = Headers {
            version: Some("2026-07-28"),
            method: Some("tools/call"),
            name: Some(name),
        };
        read(headers, body.as_bytes(), &about())
    };
    let Message::Use { sent, .. } = named("=?base64?d2Vlaw==?=") else {
        panic!()
    };
    assert_eq!(sent, json!({}));
    for wrong in ["=?base64?bW9udGg=?=", "=?base64?week?=", "=?base64?"] {
        assert_eq!(done(named(wrong)).1["error"]["code"], -32020);
    }
    // The schema wants a text in `requested`, whatever came.
    let long = "9".repeat(99);
    for (sent, back) in [
        ("2025-03-26", "2025-03-26"),
        ("new\u{7}est \u{e9}", "newest \u{e9}"),
        ("", ""),
        (long.as_str(), &long[..40]),
    ] {
        let (status, refused) = done(older(Some(sent), "ping", json!({})));
        let data =
            json!({ "supported": ["2026-07-28", "2025-11-25", "2025-06-18"], "requested": back });
        assert_eq!((status, &refused["error"]["data"]), (400, &data));
    }
    let list = json!({ "name": "week", "arguments": ["a"] });
    let (status, refused) = done(older(None, "tools/call", list));
    assert_eq!((status, &refused["error"]["code"]), (400, &json!(-32602)));
}
