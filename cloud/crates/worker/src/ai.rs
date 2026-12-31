//! Asking the AI service that a parent chose. Each request stands alone: our instructions, one message, and JSON
//! back. It offers the service nothing to act with, so whatever a text in it says, nothing can happen. No key,
//! no question and nothing that a service answers is in an error or the log: a parent learns one of the
//! contract's few reasons why it didn't work.
//!
//! There are two shapes of request, Anthropic's Messages API and OpenAI's chat completions, which other services
//! speak too. Both were written from the services' own pages of 2026-12-31.
use crate::{
    fault::{Fault, must},
    feed::out_in_the_world,
    runtime::read,
};
use api::types::{HelpProblem as Problem, HelpService};
use serde::Deserialize;
use serde_json::{Map, Value, json};
use std::time::Duration;
use worker::{AbortSignal, Fetch, Headers, Method, Request, RequestInit, RequestRedirect, Url};

/// For one request, until the last byte of its answer.
const PATIENCE_MS: u32 = 60_000;
/// The most that goes out with one request, our own words included.
const MOST_SENT: usize = 24 * 1024;
const LARGEST_ANSWER: usize = 1 << 20;
/// Some services list hundreds of models, with a page about each.
const LARGEST_LIST: usize = 8 << 20;
/// What the service may write for one request. Its thinking counts too.
const MOST_TOKENS: u32 = 8_000;
/// The most tokens in or out that one request counts for. None of ours comes near it, and whatever a service says,
/// a month's sum stays a sum.
const MOST_COUNTED: f64 = 100_000.0;
/// How long until a busy service is asked once more, unless it says so itself. One that wants longer isn't.
const AGAIN_S: u64 = 2;
const AGAIN_AT_MOST_S: u64 = 10;

/// No `compatible` service is at one of these, nor below it. The Gemini API's terms don't allow it in an app that
/// people under 18 are likely to use (https://ai.google.dev/gemini-api/terms), and children use this one. OpenAI
/// has a condition of its own, which only `openai` asks about.
const NOT_COMPATIBLE: &[&str] = &["googleapis.com", "openai.azure.com", "openai.com"];

/// Opens somebody's account at a service. It can't be printed, compared or turned into JSON, so no line of
/// code puts it into the log, an error or an answer by accident.
pub struct Key(String);

impl Key {
    pub const fn new(text: String) -> Self {
        Self(text)
    }

    /// All that anybody sees of it later.
    pub fn ending(&self) -> String {
        let skip = self.0.chars().count().saturating_sub(4);
        self.0.chars().skip(skip).collect()
    }

    /// Only for sealing it, and for the header of the request that it opens.
    pub fn open(&self) -> &str {
        &self.0
    }
}

/// What a model can be asked with, as the service said when a parent set it up.
#[derive(Clone, Copy, Default)]
pub struct Takes {
    /// How hard it thinks can be set.
    pub effort: bool,
    /// The service itself makes sure of the shape of the JSON.
    pub shape: bool,
}

pub struct Service {
    pub kind: HelpService,
    /// Everything it is asked for is below this one.
    pub address: Url,
    pub model: String,
    pub takes: Takes,
}

/// What came back.
pub struct Heard {
    /// Its words, which should be JSON.
    pub said: Result<String, Problem>,
    /// Asking again after this could help.
    pub again: Option<Duration>,
    /// Tokens in and out: what it costs.
    pub used: (i64, i64),
}

/// Why it can't be set up like this.
pub enum No {
    Key,
    Model,
    Unreachable,
}

/// Where a service is asked. `typed` is for `compatible` alone. `None` is nowhere that we ask.
pub fn address(kind: HelpService, typed: Option<&str>) -> Option<Url> {
    let mut address = match (kind, typed) {
        (HelpService::Anthropic, None) => Url::parse("https://api.anthropic.com/v1/").ok()?,
        (HelpService::Openai, None) => Url::parse("https://api.openai.com/v1/").ok()?,
        (HelpService::Compatible, Some(typed)) => {
            let typed = Url::parse(typed.trim()).ok()?;
            let plain = typed.query().is_none() && typed.fragment().is_none();
            let barred = NOT_COMPATIBLE.iter().any(|name| is_under(&typed, name));
            (plain && !barred && out_in_the_world(&typed)).then_some(typed)?
        }
        _ => return None,
    };
    let path = format!("{}/", address.path().trim_end_matches('/'));
    address.set_path(&path);
    Some(address)
}

fn is_under(address: &Url, name: &str) -> bool {
    let host = address.domain().unwrap_or_default();
    host.strip_suffix(name)
        .is_some_and(|before| before.is_empty() || before.ends_with('.'))
}

impl Service {
    /// Whether it takes this key and has this model. That is a free request, and says nothing about the family.
    pub async fn check(&self, key: &Key) -> Result<Result<Takes, No>, Fault> {
        #[derive(Deserialize)]
        struct List {
            data: Vec<Listed>,
        }
        #[derive(Deserialize)]
        struct Listed {
            id: String,
        }
        let mut address = self.address.clone();
        {
            let mut path = must(address.path_segments_mut().ok())?;
            path.pop_if_empty().push("models");
            if self.kind == HelpService::Anthropic {
                path.push(&self.model); // it knows a model's short name there too
            }
        }
        let sent = self.send(key, &address, None, LARGEST_LIST).await?;
        let Sent::Back { status, said, .. } = sent else {
            return Ok(Err(No::Unreachable));
        };
        Ok(match (status, self.kind) {
            (200, HelpService::Anthropic) => {
                let said: Value = serde_json::from_slice(&said).unwrap_or_default();
                let can = |what: &str| {
                    let there = said.pointer(&format!("/capabilities/{what}/supported"));
                    there.and_then(Value::as_bool).unwrap_or(false)
                };
                Ok(Takes {
                    effort: can("effort"),
                    shape: can("structured_outputs"),
                })
            }
            (200, _) => match serde_json::from_slice::<List>(&said) {
                Ok(list) if list.data.iter().any(|one| one.id == self.model) => Ok(Takes {
                    effort: false,
                    shape: self.kind == HelpService::Openai,
                }),
                Ok(_) => Err(No::Model),
                Err(_) => Err(No::Unreachable),
            },
            (401 | 403, _) => Err(No::Key),
            (404, HelpService::Anthropic) => Err(No::Model),
            _ => Err(No::Unreachable),
        })
    }

    /// One request. `shape` is the JSON schema of the answer.
    pub async fn ask(
        &self,
        key: &Key,
        instructions: &str,
        message: &str,
        shape: &Value,
    ) -> Result<Heard, Fault> {
        let nothing = |problem, again| Heard {
            said: Err(problem),
            again,
            used: (0, 0),
        };
        let body = self.body(instructions, message, shape).to_string();
        if body.len() > MOST_SENT {
            return Ok(nothing(Problem::OurMistake, None));
        }
        let path = match self.kind {
            HelpService::Anthropic => "messages",
            HelpService::Openai | HelpService::Compatible => "chat/completions",
        };
        let address = must(self.address.join(path).ok())?;
        let sent = self.send(key, &address, Some(body), LARGEST_ANSWER).await?;
        Ok(match sent {
            Sent::Back {
                status: 200, said, ..
            } => match self.kind {
                HelpService::Anthropic => anthropic(&said),
                HelpService::Openai | HelpService::Compatible => openai(&said),
            },
            Sent::Back {
                status,
                said,
                again,
            } => {
                let problem = problem(status, &said);
                nothing(problem, again.filter(|_| problem == Problem::Busy))
            }
            Sent::Lost => nothing(Problem::Busy, Some(Duration::from_secs(AGAIN_S))),
            // It may still be at work on it, and asking again would cost the same again.
            Sent::Late => nothing(Problem::Unfinished, None),
        })
    }

    /// How much room a request has left when it holds this.
    pub fn room(&self, instructions: &str, message: &str, shape: &Value) -> usize {
        let body = self.body(instructions, message, shape).to_string();
        MOST_SENT.saturating_sub(body.len())
    }

    fn body(&self, instructions: &str, message: &str, shape: &Value) -> Value {
        // Otherwise by asking for it.
        let instructions = match self.takes.shape {
            true => instructions.to_owned(),
            false => format!(
                "{instructions}\nAnswer with one JSON object that fits this schema, and with nothing else:\n{shape}"
            ),
        };
        let user = json!({"role": "user", "content": message});
        let mut body = Map::new();
        let mut set = |name: &str, value: Value| body.insert(name.into(), value);
        set("model", json!(self.model));
        if self.kind == HelpService::Anthropic {
            set("max_tokens", json!(MOST_TOKENS));
            set("system", json!(instructions));
            set("messages", json!([user]));
            let mut output = Map::new();
            if self.takes.effort {
                output.insert("effort".into(), json!("low"));
            }
            if self.takes.shape {
                let format = json!({"type": "json_schema", "schema": shape});
                output.insert("format".into(), format);
            }
            if !output.is_empty() {
                set("output_config", output.into());
            }
            return body.into();
        }
        let system = json!({"role": "system", "content": instructions});
        set("messages", json!([system, user]));
        if self.takes.shape {
            let format = json!({"name": "answer", "strict": true, "schema": shape});
            let format = json!({"type": "json_schema", "json_schema": format});
            set("response_format", format);
        }
        if self.kind == HelpService::Openai {
            set("max_completion_tokens", json!(MOST_TOKENS));
            // Left out, some accounts keep what is said. Others that speak like OpenAI may not know the word.
            set("store", json!(false));
        } else {
            set("max_tokens", json!(MOST_TOKENS));
        }
        body.into()
    }

    async fn send(
        &self,
        key: &Key,
        address: &Url,
        body: Option<String>,
        largest: usize,
    ) -> Result<Sent, Fault> {
        let headers = Headers::new();
        headers.set("accept", "application/json")?;
        if self.kind == HelpService::Anthropic {
            headers.set("x-api-key", key.open())?;
            headers.set("anthropic-version", "2026-10-21")?;
        } else {
            headers.set("authorization", &format!("Bearer {}", key.open()))?;
        }
        let mut asked = RequestInit::new();
        asked.with_redirect(RequestRedirect::Manual); // which would take the key and the family's day elsewhere
        if let Some(body) = body {
            headers.set("content-type", "application/json")?;
            asked.with_method(Method::Post).with_body(Some(body.into()));
        }
        asked.with_headers(headers);
        let asked = Request::new_with_init(address.as_str(), &asked)?;
        let limit: AbortSignal = web_sys::AbortSignal::timeout_with_u32(PATIENCE_MS).into();
        let lost = || match limit.aborted() {
            true => Sent::Late,
            false => Sent::Lost,
        };
        let Ok(mut answer) = Fetch::Request(asked).send_with_signal(&limit).await else {
            return Ok(lost());
        };
        let status = answer.status_code();
        let header = |name| answer.headers().get(name).ok().flatten();
        let wait = header("retry-after").and_then(|wait| wait.trim().parse().ok());
        let wait = wait.unwrap_or(AGAIN_S);
        let may = header("x-should-retry").as_deref() != Some("false") && wait <= AGAIN_AT_MOST_S;
        let said = match answer.stream() {
            Ok(body) => match read(body, largest).await {
                Ok(said) => said.unwrap_or_default(), // too much of it reads as nothing
                Err(_) => return Ok(lost()),
            },
            Err(_) => Vec::new(), // there is none
        };
        Ok(Sent::Back {
            status,
            said,
            again: may.then_some(Duration::from_secs(wait)),
        })
    }
}

/// What became of a request.
enum Sent {
    Back {
        status: u16,
        said: Vec<u8>,
        /// After this it may be asked once more, if it was only busy.
        again: Option<Duration>,
    },
    /// The connection failed.
    Lost,
    Late,
}

/// https://platform.claude.com/docs/en/api/messages/create
fn anthropic(said: &[u8]) -> Heard {
    #[derive(Deserialize)]
    struct Said {
        content: Vec<Value>,
        stop_reason: Option<String>,
        #[serde(default)]
        usage: Value,
    }
    let Ok(all) = serde_json::from_slice::<Said>(said) else {
        return unreadable();
    };
    // Its thinking comes first, in blocks of another kind.
    let text = |block: &Value| {
        let of = |name| block.get(name).and_then(Value::as_str);
        let text = of("text").filter(|_| of("type") == Some("text"))?;
        Some(text.to_owned())
    };
    let text = all.content.iter().filter_map(text).next_back();
    // Its JSON never fitted the schema, which can go well the next time.
    // https://platform.claude.com/docs/en/build-with-claude/structured-outputs/troubleshooting
    let misshapen = all.stop_reason.as_deref() == Some("schema_enforcement_failed");
    Heard {
        said: match (all.stop_reason.as_deref(), text) {
            (Some("end_turn"), Some(text)) => Ok(text),
            (Some("refusal"), _) => Err(Problem::WontAnswer),
            _ => Err(Problem::Unfinished),
        },
        again: misshapen.then_some(Duration::ZERO),
        used: tokens(&all.usage, ["input_tokens", "output_tokens"]),
    }
}

/// https://developers.openai.com/api/reference/resources/chat
fn openai(said: &[u8]) -> Heard {
    #[derive(Deserialize)]
    struct Said {
        choices: Vec<Choice>,
        #[serde(default)]
        usage: Value,
    }
    #[derive(Deserialize)]
    struct Choice {
        finish_reason: Option<String>,
        message: Message,
    }
    #[derive(Deserialize)]
    struct Message {
        content: Option<String>,
        refusal: Option<String>,
    }
    let Ok(all) = serde_json::from_slice::<Said>(said) else {
        return unreadable();
    };
    let said = match all.choices.into_iter().next() {
        Some(one) if one.message.refusal.is_some() => Err(Problem::WontAnswer),
        Some(one) => match one.finish_reason.as_deref() {
            Some("content_filter") => Err(Problem::WontAnswer),
            Some("length") => Err(Problem::Unfinished),
            _ => one.message.content.ok_or(Problem::Unfinished),
        },
        None => Err(Problem::Unfinished),
    };
    Heard {
        said,
        again: None,
        used: tokens(&all.usage, ["prompt_tokens", "completion_tokens"]),
    }
}

/// How many went in and out, as far as that can be read: a good answer isn't lost because of its bill.
fn tokens(usage: &Value, [input, output]: [&str; 2]) -> (i64, i64) {
    let count = |name| {
        let said = usage.get(name).and_then(Value::as_f64).unwrap_or(0.0);
        said.clamp(0.0, MOST_COUNTED) as i64
    };
    (count(input), count(output))
}

const fn unreadable() -> Heard {
    Heard {
        said: Err(Problem::Unfinished),
        again: None,
        used: (0, 0),
    }
}

/// Why it didn't work, by the status and by the service's fixed words for it. Its sentences don't count, but for how
/// one of Anthropic's begins: a limit that an account's owner has set has no fixed word there
/// (https://platform.claude.com/docs/en/api/rate-limits#setting-your-own-spend-limit).
/// https://platform.claude.com/docs/en/api/errors and https://developers.openai.com/api/docs/guides/error-codes
fn problem(status: u16, said: &[u8]) -> Problem {
    const NO_CREDIT: &[&str] = &[
        "api_key_spend_limit_exceeded",
        "billing_error",
        "contract_spend_limit_reached",
        "credit_balance_exhausted",
        "enforced_spend_limit_reached",
        "insufficient_quota",
        "organization_spend_limit_exceeded",
        "organization_usage_limit_exceeded",
        "project_spend_limit_exceeded",
    ];
    const OWN_LIMIT: &[&str] = &[
        "You have reached your specified API usage limits",
        "You have reached your specified workspace API usage limits",
    ];
    const WONT_ANSWER: &[&str] = &["invalid_prompt", "misalignment_policy_violation"];
    let said: Value = serde_json::from_slice(said).unwrap_or_default();
    let is = |words: &[&str]| {
        let places = ["/error/details/error_code", "/error/code", "/error/type"];
        let mut found = places
            .iter()
            .filter_map(|place| said.pointer(place)?.as_str());
        found.any(|word| words.contains(&word))
    };
    let sentence = said.pointer("/error/message").and_then(Value::as_str);
    let begins = |sentence: &str| OWN_LIMIT.iter().any(|start| sentence.starts_with(start));
    match status {
        _ if is(NO_CREDIT) => Problem::NoCredit,
        400 if sentence.is_some_and(begins) => Problem::NoCredit,
        _ if is(WONT_ANSWER) => Problem::WontAnswer,
        401 | 403 => Problem::BadKey,
        402 => Problem::NoCredit,
        408 | 409 | 429 | 500.. => Problem::Busy,
        _ => Problem::OurMistake, // a redirect too
    }
}

/// The JSON object in a text, also when it stands in a fence or between words.
pub fn json_in(text: &str) -> Option<Value> {
    let (start, end) = (text.find('{')?, text.rfind('}')?);
    serde_json::from_str(text.get(start..=end)?).ok()
}

/// US cents for a million tokens in and out: Anthropic's list prices, read on 2026-12-31 at
/// https://platform.claude.com/docs/en/about-claude/pricing. What another service takes isn't known here.
const PRICES: &[(&str, i64, i64)] = &[
    ("claude-fable-5", 1000, 5000),
    ("claude-fable-5-1", 1000, 5000),
    ("claude-fable-5-2", 800, 4000),
    ("claude-haiku-4-5", 100, 500),
    ("claude-haiku-4-5-20251001", 100, 500),
    ("claude-haiku-5-5", 10, 50), // for a prompt of up to 100,000 tokens, and ours are far smaller
    ("claude-opus-4-5-20251101", 500, 2500),
    ("claude-opus-4-6", 500, 2500),
    ("claude-opus-4-7", 500, 2500),
    ("claude-opus-4-8", 500, 2500),
    ("claude-opus-5", 500, 2500),
    ("claude-opus-5-5", 400, 2000),
    ("claude-opus-5-6", 400, 2000),
    ("claude-sonnet-4-6", 300, 1500),
    ("claude-sonnet-5", 200, 1000),
    ("claude-sonnet-5-5", 200, 1000),
    ("claude-sonnet-5-6", 200, 1000),
];

/// What so many tokens in and out cost, in millionths of a cent. `None` when that isn't known.
pub fn price(kind: HelpService, model: &str, (input, output): (i64, i64)) -> Option<i64> {
    let known = PRICES.iter().find(|(name, ..)| *name == model);
    let (_, one_in, one_out) = known.filter(|_| kind == HelpService::Anthropic)?;
    Some(input * one_in + output * one_out)
}
