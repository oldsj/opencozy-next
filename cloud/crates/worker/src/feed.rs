//! Fetching a calendar from an address that a parent typed. The address is a secret, because whoever has it
//! can read the calendar: no part of it is in an answer, an error or the log. Neither is what comes back:
//! a parent learns one of the contract's few reasons why it didn't work.
use crate::{
    fault::{Fault, must},
    runtime::read,
};
use api::types::CalendarErrorCode as Why;
use worker::{Fetch, Headers, Request, RequestInit, RequestRedirect, Url};

/// For all of it, also when the address sends us on. The other jobs of this household wait meanwhile.
const PATIENCE_MS: u32 = 8_000;
const LARGEST: usize = 5 * 1024 * 1024;
const MOST_REDIRECTS: usize = 3;
/// Names that only mean something inside a network. Ours isn't one, but nobody should get to try.
const INSIDE: &[&str] = &[
    "arpa",
    "corp",
    "home",
    "internal",
    "intranet",
    "lan",
    "local",
    "localdomain",
    "localhost",
    "onion",
    "private",
];

/// The address of a calendar out in the world, or `None`: only https, on its usual port, at a name.
pub fn address(text: &str) -> Option<Url> {
    let text = text.trim();
    // Calendar programs have a word of their own for it.
    let calendar = ["webcal://", "webcals://"].into_iter().find_map(|word| {
        let start = text.get(..word.len())?;
        let rest = text.get(word.len()..)?;
        start
            .eq_ignore_ascii_case(word)
            .then(|| format!("https://{rest}"))
    });
    let mut url = Url::parse(calendar.as_deref().unwrap_or(text)).ok()?;
    url.set_fragment(None);
    out_in_the_world(&url).then_some(url)
}

/// Whether we ask an address that somebody typed: only https, on its usual port, at a name that means something
/// everywhere. `ai.rs` goes by it too.
pub fn out_in_the_world(url: &Url) -> bool {
    // `domain` is `None` for every way to write an IP address.
    let name = url.domain().unwrap_or_default();
    let last = name.rsplit_once('.').map(|(_, last)| last);
    url.scheme() == "https"
        && url.port().is_none()
        && url.username().is_empty()
        && url.password().is_none()
        && last.is_some_and(|last| !last.is_empty() && !INSIDE.contains(&last))
}

/// What is there, or why not.
pub async fn fetch(address: &str) -> Result<Result<Vec<u8>, Why>, Fault> {
    let mut url = must(self::address(address))?;
    let limit = web_sys::AbortSignal::timeout_with_u32(PATIENCE_MS).into();
    for _ in 0..=MOST_REDIRECTS {
        let headers = Headers::new();
        headers.set("accept", "text/calendar")?;
        headers.set("user-agent", "OpenCozy-calendar/1")?;
        let mut asked = RequestInit::new();
        asked
            .with_headers(headers)
            .with_redirect(RequestRedirect::Manual); // so that each address is checked
        let asked = Request::new_with_init(url.as_str(), &asked)?;
        let Ok(mut answer) = Fetch::Request(asked).send_with_signal(&limit).await else {
            return Ok(Err(Why::Timeout));
        };
        let why = match answer.status_code() {
            200 => {
                let Ok(body) = answer.stream() else {
                    return Ok(Err(Why::InvalidCalendar));
                };
                return Ok(match read(body, LARGEST).await {
                    Ok(Some(file)) => Ok(file),
                    Ok(None) => Err(Why::TooLarge),
                    Err(_) => Err(Why::Timeout),
                });
            }
            301 | 302 | 303 | 307 | 308 => {
                let next = answer.headers().get("location")?;
                let next = next.and_then(|next| url.join(&next).ok());
                match next.filter(out_in_the_world) {
                    Some(next) => {
                        url = next;
                        continue;
                    }
                    None => Why::InvalidCalendar,
                }
            }
            401 | 403 => Why::AccessDenied,
            404 | 410 => Why::NotFound,
            429 => Why::RateLimited,
            500.. => Why::Timeout,
            _ => Why::InvalidCalendar,
        };
        return Ok(Err(why));
    }
    Ok(Err(Why::InvalidCalendar))
}
