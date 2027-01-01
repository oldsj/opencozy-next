//! The Model Context Protocol, as far as a server with tools needs it: one message in, one answer out, and nothing
//! kept in between. No clock, no storage and no network. Who may ask, and what a tool does, is up to the caller.
//!
//! It is written by hand because `rmcp`, the official Rust crate, needs an operating system's clock and stops in a
//! Worker. It speaks two generations, because Claude's own apps do:
//!
//! - [2026-07-28](https://modelcontextprotocol.io/specification/2026-07-28), in which every message says everything.
//! - The two before it, which begin with `initialize`. That leaves nothing behind here, so it is only an answer. Not
//!   2025-03-26: a server that names it has to take several messages at once.
//!
//! It is a copy of the crate that two other apps of the same owner have, as of 74d1d0dc there, until the app template has
//! it. Five faults are fixed here and not there yet: an answer to what couldn't be read has no `id` (it was null, which
//! MCP doesn't allow), `Mcp-Name` may come in Base64, a tool gets an object as `arguments` or isn't used, 2025-03-26 isn't
//! named any more, and `requested` in the answer to an unknown version is always a text.
#[cfg(test)]
mod tests;

use base64ct::{Base64, Encoding};
use serde_json::{Map, Value, json};

const NEWEST: &str = "2026-07-28";
/// The latest one first.
const OLDER: [&str; 2] = ["2025-11-25", "2025-06-18"];
/// An unknown version goes back to who sent it, up to here.
const MOST_OF_A_VERSION: usize = 40;

const NOT_JSON: i64 = -32700;
const NOT_A_REQUEST: i64 = -32600;
const NO_SUCH_METHOD: i64 = -32601;
const BAD_PARAMS: i64 = -32602;
const HEADER_MISMATCH: i64 = -32020;
const UNSUPPORTED_VERSION: i64 = -32022;

/// The headers of a request that repeat what is in its body.
#[derive(Clone, Copy, Default)]
pub struct Headers<'a> {
    /// `MCP-Protocol-Version`
    pub version: Option<&'a str>,
    /// `Mcp-Method`
    pub method: Option<&'a str>,
    /// `Mcp-Name`
    pub name: Option<&'a str>,
}

/// What a client gets to know about this server. It is the same for everybody.
pub struct About {
    pub name: &'static str,
    pub version: &'static str,
    /// For the model. Claude Code cuts it at 4,096 characters.
    pub instructions: &'static str,
    /// As `tools/list` has them, always in the same order.
    pub tools: Vec<Value>,
}

/// A status, and a body unless there is nothing to say.
#[derive(Debug, PartialEq)]
pub struct Reply {
    pub status: u16,
    pub body: Option<Value>,
}

/// What a message is.
#[derive(Debug)]
pub enum Message {
    /// Answered already, without anything about a person.
    Done(Reply),
    /// A tool is to be used. Its name is one of `About::tools`.
    Use {
        tool: String,
        sent: Value,
        asked: Asked,
    },
}

/// The question that an answer belongs to.
#[derive(Debug)]
pub struct Asked {
    id: Value,
    is_newest: bool,
    /// The name and version of this server.
    from: Value,
}

impl Asked {
    /// The answer of a tool.
    pub fn answer(self, answer: &Value) -> Reply {
        self.say(&answer.to_string(), false)
    }

    /// The tool couldn't do it. The model reads why, so that it can do better or tell the person.
    pub fn wrong(self, why: &str) -> Reply {
        self.say(why, true)
    }

    fn say(self, text: &str, is_error: bool) -> Reply {
        let mut result = Map::new();
        result.insert("content".into(), json!([{ "type": "text", "text": text }]));
        result.insert("isError".into(), is_error.into());
        self.result(result)
    }

    fn result(self, mut result: Map<String, Value>) -> Reply {
        if self.is_newest {
            result.insert("resultType".into(), "complete".into());
            let meta = json!({ "io.modelcontextprotocol/serverInfo": self.from });
            result.insert("_meta".into(), meta);
        }
        let body = json!({ "jsonrpc": "2.0", "id": self.id, "result": result });
        Reply {
            status: 200,
            body: Some(body),
        }
    }
}

/// `id` is nothing when it couldn't be read. MCP leaves it out then, unlike plain JSON-RPC, which says null.
fn refuse(
    status: u16,
    id: impl Into<Option<Value>>,
    code: i64,
    message: &str,
    data: Option<Value>,
) -> Message {
    let mut error = json!({ "code": code, "message": message });
    if let (Some(data), Some(error)) = (data, error.as_object_mut()) {
        error.insert("data".into(), data);
    }
    let mut body = json!({ "jsonrpc": "2.0", "error": error });
    if let (Some(id), Some(body)) = (id.into(), body.as_object_mut()) {
        body.insert("id".into(), id);
    }
    Message::Done(Reply {
        status,
        body: Some(body),
    })
}

/// Whether the header says this name: as it is, or in the Base64 form for names that don't fit in a header.
fn says(header: Option<&str>, name: &str) -> bool {
    let Some(header) = header else {
        return false;
    };
    let coded = header.strip_prefix("=?base64?");
    match coded.and_then(|header| header.strip_suffix("?=")) {
        Some(coded) => Base64::decode_vec(coded).is_ok_and(|plain| plain == name.as_bytes()),
        None => header == name,
    }
}

/// Reads one message.
pub fn read(headers: Headers<'_>, body: &[u8], about: &About) -> Message {
    let Ok(message) = serde_json::from_slice::<Value>(body) else {
        return refuse(400, None, NOT_JSON, "This isn't JSON.", None);
    };
    let not_a_request = || {
        let why = "This isn't a single JSON-RPC 2.0 message.";
        refuse(400, None, NOT_A_REQUEST, why, None)
    };
    let is_ours = message.get("jsonrpc").is_some_and(|it| it == "2.0");
    let Some(method) = message.get("method").and_then(Value::as_str) else {
        return not_a_request();
    };
    let id = match message.get("id") {
        _ if !is_ours => return not_a_request(),
        // It tells us something, and wants no answer.
        None => {
            let (status, body) = (202, None);
            return Message::Done(Reply { status, body });
        }
        Some(id) if id.is_string() || id.is_i64() || id.is_u64() => id.clone(),
        Some(_) => return not_a_request(),
    };
    let params = message.get("params").unwrap_or(&Value::Null);
    let meta = |name: &str| {
        let name = format!("io.modelcontextprotocol/{name}");
        params.get("_meta").and_then(|meta| meta.get(name))
    };
    let said = meta("protocolVersion").and_then(Value::as_str);

    let mismatch = |id| {
        let why = "The headers don't say the same as the message.";
        refuse(400, id, HEADER_MISMATCH, why, None)
    };
    if headers.version.is_some() && said.is_some() && headers.version != said {
        return mismatch(id);
    }
    // A message that says no version is served as one of the older ones. The specification of 2026-07-28 wants it refused by
    // a server that doesn't speak 2025-03-26. That waits until Claude on the web and on the phone has connected once.
    let version = headers.version.or(said);
    let is_newest = version == Some(NEWEST);
    if let Some(asked_for) = version.filter(|version| !is_newest && !OLDER.contains(version)) {
        let supported: Vec<_> = [NEWEST].into_iter().chain(OLDER).collect();
        let plain = asked_for.chars().filter(|letter| !letter.is_control());
        let requested: String = plain.take(MOST_OF_A_VERSION).collect();
        let data = json!({ "supported": supported, "requested": requested });
        let why = "This server doesn't speak that version.";
        return refuse(400, id, UNSUPPORTED_VERSION, why, Some(data));
    }
    let name = params
        .get("name")
        .and_then(Value::as_str)
        .unwrap_or_default();
    if is_newest {
        if said.is_none() || !meta("clientCapabilities").is_some_and(Value::is_object) {
            let why = "`_meta` has to have the protocol version and the client's capabilities.";
            return refuse(400, id, BAD_PARAMS, why, None);
        }
        let is_name_said = method != "tools/call" || says(headers.name, name);
        if headers.version != said || headers.method != Some(method) || !is_name_said {
            return mismatch(id);
        }
    }

    let from = json!({ "name": about.name, "version": about.version });
    let asked = Asked {
        id: id.clone(),
        is_newest,
        from: from.clone(),
    };
    if method == "tools/call" {
        let mut tools = about.tools.iter();
        if !tools.any(|tool| tool.get("name") == params.get("name")) {
            return refuse(200, id, BAD_PARAMS, "There is no such tool.", None);
        }
        let sent = match params.get("arguments") {
            None | Some(Value::Null) => json!({}),
            Some(sent) if sent.is_object() => sent.clone(),
            Some(_) => return refuse(400, id, BAD_PARAMS, "`arguments` is an object.", None),
        };
        let tool = name.into();
        return Message::Use { tool, sent, asked };
    }
    let done = |result: Value| {
        let mut result = result.as_object().cloned().unwrap_or_default();
        if is_newest {
            // The tools are the same for everybody, and a new release can change them.
            result.insert("ttlMs".into(), (60 * 60 * 1000).into());
            result.insert("cacheScope".into(), "public".into());
        }
        Message::Done(asked.result(result))
    };
    match method {
        "server/discover" if is_newest => {
            let supported: Vec<_> = [NEWEST].into_iter().chain(OLDER).collect();
            done(json!({
                "supportedVersions": supported,
                "capabilities": { "tools": {} },
                "instructions": about.instructions,
            }))
        }
        "initialize" if !is_newest => {
            let wanted = params.get("protocolVersion").and_then(Value::as_str);
            let mut older = OLDER.into_iter();
            let version = older.find(|version| Some(*version) == wanted);
            done(json!({
                "protocolVersion": version.unwrap_or(OLDER[0]),
                "capabilities": { "tools": {} },
                "serverInfo": from,
                "instructions": about.instructions,
            }))
        }
        "ping" if !is_newest => done(json!({})),
        "tools/list" => done(json!({ "tools": about.tools })),
        _ => {
            let status = if is_newest { 404 } else { 200 };
            refuse(status, id, NO_SUCH_METHOD, "There is no such method.", None)
        }
    }
}
