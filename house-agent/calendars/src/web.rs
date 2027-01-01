//! How this program talks to anybody: with TLS, for a limited time, to an address we checked. ureq's own
//! errors hold addresses, so none of them gets out of here.
use std::fmt;
use std::time::Duration;

use ureq::http::{Request, Response};
use ureq::{Agent, Body, Error};

/// The largest answer. A family's calendar for six weeks is far below it.
const LARGEST: u64 = 8 * 1024 * 1024;
const PATIENCE: Duration = Duration::from_secs(60);

/// Why something didn't work, in words for the log: no address, no name and no title.
#[derive(Debug, PartialEq, Eq)]
pub enum Trouble {
    /// Apple says no to the Apple ID or the password. Nobody may try again by themselves.
    Refused,
    Unreachable,
    Elsewhere,
    TooMuch,
    NotUnderstood,
    Apple(u16),
    Server(u16),
}

impl fmt::Display for Trouble {
    fn fmt(&self, to: &mut fmt::Formatter) -> fmt::Result {
        match self {
            Self::Refused => to.write_str("Apple refused the Apple ID or the password"),
            Self::Unreachable => to.write_str("no connection, or it took too long"),
            Self::Elsewhere => to.write_str("Apple's answer led outside icloud.com"),
            Self::TooMuch => to.write_str("more events than can be sent"),
            Self::NotUnderstood => to.write_str("the answer made no sense"),
            Self::Apple(status) => write!(to, "Apple answered {status}"),
            Self::Server(401) => to.write_str("the server answered 401, check its key"),
            Self::Server(404) => {
                to.write_str("the server answered 404, a parent has to add this calendar first")
            }
            Self::Server(status) => write!(to, "the server answered {status}"),
        }
    }
}

/// `https://host/path` and nothing else: no user, no fragment.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Address {
    pub host: String,
    /// `https://host`, with the port if it isn't the usual one.
    pub origin: String,
    path: String,
}

impl Address {
    pub fn read(text: &str) -> Option<Self> {
        let (scheme, rest) = text.split_once("://")?;
        // The pretend servers in the tests have no certificate.
        if scheme != "https" && !(cfg!(test) && scheme == "http") {
            return None;
        }
        let (place, path) = rest.split_at(rest.find('/').unwrap_or(rest.len()));
        let (host, port) = match place.split_once(':') {
            Some((host, port)) => (host, Some(port.parse::<u16>().ok()?)),
            None => (place, None),
        };
        let host = host.to_ascii_lowercase();
        let letters = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit() || b".-".contains(&c);
        if host.is_empty() || !host.bytes().all(letters) {
            return None;
        }
        let port = port.filter(|port| *port != 443);
        let port = port.map(|port| format!(":{port}")).unwrap_or_default();
        Self {
            origin: format!("{scheme}://{host}{port}"),
            host,
            path: String::new(),
        }
        .to(if path.is_empty() { "/" } else { path })
    }

    /// Where a path, or a whole address, in an answer from here leads.
    pub fn to(&self, text: &str) -> Option<Self> {
        if !text.starts_with('/') {
            return Self::read(text);
        }
        let fine = text.len() <= 2048 && text.bytes().all(|c| c.is_ascii_graphic() && c != b'#');
        fine.then(|| Self {
            path: text.to_owned(),
            ..self.clone()
        })
    }

    pub fn is_only_a_host(&self) -> bool {
        self.path == "/"
    }
}

impl fmt::Display for Address {
    fn fmt(&self, to: &mut fmt::Formatter) -> fmt::Result {
        write!(to, "{}{}", self.origin, self.path)
    }
}

pub struct Web(Agent);

impl Web {
    pub fn new() -> Self {
        let agent = Agent::config_builder()
            .https_only(!cfg!(test))
            .proxy(None)
            .max_redirects(0)
            .max_redirects_will_error(false)
            .http_status_as_error(false)
            .allow_non_standard_methods(true)
            .timeout_global(Some(PATIENCE))
            .user_agent("house-calendars");
        Self(agent.build().new_agent())
    }

    /// One request. It never follows a redirect: whoever asks looks at the new address first.
    pub fn ask(&self, request: Request<&str>) -> Result<Response<Body>, Trouble> {
        self.0.run(request).map_err(trouble)
    }
}

pub fn text(answer: &mut Response<Body>) -> Result<String, Trouble> {
    let body = answer.body_mut().with_config().limit(LARGEST);
    String::from_utf8(body.read_to_vec().map_err(trouble)?).map_err(|_| Trouble::NotUnderstood)
}

fn trouble(error: Error) -> Trouble {
    match error {
        Error::BodyExceedsLimit(_) | Error::LargeResponseHeader(..) => Trouble::TooMuch,
        _ => Trouble::Unreachable,
    }
}
