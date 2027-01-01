//! Reads calendars at iCloud (CalDAV, RFC 4791). Nothing here can change one: `Ask` has the only two kinds of
//! request there are. The password goes only to hosts under icloud.com, also when an answer names another.
use roxmltree::{Document, Node, ParsingOptions};
use ureq::http::{HeaderValue, Request, header};

use crate::web::{Address, Trouble, Web, text};

const START: &str = "https://caldav.icloud.com/";
const REDIRECTS: usize = 5;
/// The most events of one calendar in six weeks, one that repeats counted once.
const MOST_FILES: usize = 2_000;
/// How many we ask for by name at once, when Apple lists them without what is in them.
const AT_ONCE: usize = 100;

const DAV: &str = "DAV:";
const CAL: &str = "urn:ietf:params:xml:ns:caldav";

#[derive(Clone, Copy)]
enum Ask {
    Propfind,
    Report,
}

pub struct Apple {
    web: Web,
    start: Address,
    sign_in: HeaderValue,
}

/// A calendar there, as `find` shows it.
pub struct Found {
    pub name: String,
    pub address: Address,
}

impl Apple {
    pub fn new(sign_in: HeaderValue) -> Option<Self> {
        Some(Self::at(Address::read(START)?, sign_in))
    }

    pub fn at(start: Address, sign_in: HeaderValue) -> Self {
        let web = Web::new();
        Self {
            web,
            start,
            sign_in,
        }
    }

    /// Whether the password may go there. Only the tests have another place: the one they start at.
    pub fn allows(&self, address: &Address) -> bool {
        let host = &address.host;
        let apple = host == "icloud.com" || host.ends_with(".icloud.com");
        (apple && address.origin == format!("https://{host}"))
            || (cfg!(test) && address.origin == self.start.origin)
    }

    /// Every calendar of the account that has events.
    pub fn find(&self) -> Result<Vec<Found>, Trouble> {
        let me = self.leads_to(&self.start, DAV, "current-user-principal")?;
        let home = self.leads_to(&me, CAL, "calendar-home-set")?;
        let wanted = r#"<D:propfind xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:resourcetype/><D:displayname/><C:supported-calendar-component-set/></D:prop></D:propfind>"#;
        let (from, answer) = self.ask(Ask::Propfind, &home, "1", wanted)?;
        let all = answers(&answer, |one| {
            let is = one.property(DAV, "resourcetype");
            if !is.is_some_and(|is| child(is, CAL, "calendar").is_some()) {
                return Ok(None);
            }
            // Reminders are calendars too, without events. One that doesn't say may have anything.
            let parts = one.property(CAL, "supported-calendar-component-set");
            let events = parts.is_none_or(|parts| {
                let mut parts = parts
                    .children()
                    .filter(|part| part.has_tag_name((CAL, "comp")));
                parts.any(|part| part.attribute("name") == Some("VEVENT"))
            });
            let address = from.to(&one.href()?).ok_or(Trouble::Elsewhere)?;
            let name = one.property(DAV, "displayname").map(words);
            Ok(events.then(|| Found {
                name: name.unwrap_or_default(),
                address,
            }))
        })?;
        let all: Vec<_> = all.into_iter().flatten().collect();
        if all.iter().any(|one| !self.allows(&one.address)) {
            return Err(Trouble::Elsewhere);
        }
        Ok(all)
    }

    fn leads_to(&self, address: &Address, space: &str, name: &str) -> Result<Address, Trouble> {
        let wanted = format!(
            r#"<D:propfind xmlns:D="DAV:"><D:prop><X:{name} xmlns:X="{space}"/></D:prop></D:propfind>"#
        );
        let (from, answer) = self.ask(Ask::Propfind, address, "0", &wanted)?;
        let all = answers(&answer, |one| {
            let holds = one.property(space, name);
            Ok(holds.and_then(|holds| child(holds, DAV, "href")).map(words))
        })?;
        let href = all.into_iter().flatten().next();
        let href = href.ok_or(Trouble::NotUnderstood)?;
        from.to(href.trim()).ok_or(Trouble::Elsewhere)
    }

    /// The calendar files of everything that is on between two moments, both as in `20270101T050000Z`. All of
    /// them or none: one that is missing would look canceled.
    pub fn files(&self, calendar: &Address, from: &str, to: &str) -> Result<Vec<String>, Trouble> {
        let wanted = format!(
            r#"<C:calendar-query xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/><C:calendar-data/></D:prop><C:filter><C:comp-filter name="VCALENDAR"><C:comp-filter name="VEVENT"><C:time-range start="{from}" end="{to}"/></C:comp-filter></C:comp-filter></C:filter></C:calendar-query>"#
        );
        let (at, answer) = self.ask(Ask::Report, calendar, "1", &wanted)?;
        let all = answers(&answer, |one| {
            // 507 for the calendar itself, for example: there is more than this.
            if let Some(status) = one.status()? {
                return Err(Trouble::Apple(status));
            }
            Ok((one.href()?, one.file()))
        })?;
        if all.len() > MOST_FILES {
            return Err(Trouble::TooMuch);
        }
        let mut files = Vec::new();
        let mut unread = Vec::new();
        for (href, file) in all {
            match file {
                Some(file) => files.push(file),
                None => unread.push(href),
            }
        }
        for some in unread.chunks(AT_ONCE) {
            files.extend(self.by_name(&at, some)?);
        }
        Ok(files)
    }

    fn by_name(&self, calendar: &Address, hrefs: &[String]) -> Result<Vec<String>, Trouble> {
        let hrefs_of = |href: &String| format!("<D:href>{}</D:href>", escaped(href));
        let wanted = format!(
            r#"<C:calendar-multiget xmlns:D="DAV:" xmlns:C="urn:ietf:params:xml:ns:caldav"><D:prop><D:getetag/><C:calendar-data/></D:prop>{}</C:calendar-multiget>"#,
            hrefs.iter().map(hrefs_of).collect::<String>()
        );
        let (_, answer) = self.ask(Ask::Report, calendar, "1", &wanted)?;
        let all = answers(&answer, |one| match (one.status()?, one.file()) {
            (Some(404), _) => Ok(None), // deleted since we got the list
            (None, Some(file)) => Ok(Some(file)),
            (Some(status), _) => Err(Trouble::Apple(status)),
            (None, None) => Err(Trouble::NotUnderstood),
        })?;
        if all.len() != hrefs.len() {
            return Err(Trouble::NotUnderstood);
        }
        Ok(all.into_iter().flatten().collect())
    }

    /// The answer, and where it came from in the end.
    fn ask(
        &self,
        ask: Ask,
        to: &Address,
        depth: &str,
        body: &str,
    ) -> Result<(Address, String), Trouble> {
        let method = match ask {
            Ask::Propfind => "PROPFIND",
            Ask::Report => "REPORT",
        };
        let mut address = to.clone();
        for _ in 0..=REDIRECTS {
            if !self.allows(&address) {
                return Err(Trouble::Elsewhere);
            }
            let request = Request::builder()
                .method(method)
                .uri(address.to_string())
                .header(header::AUTHORIZATION, self.sign_in.clone())
                .header(header::CONTENT_TYPE, "application/xml; charset=utf-8")
                .header("Depth", depth)
                .body(body)
                .map_err(|_| Trouble::NotUnderstood)?;
            let mut answer = self.web.ask(request)?;
            match answer.status().as_u16() {
                207 => return Ok((address, text(&mut answer)?)),
                301 | 302 | 307 | 308 => {
                    let location = answer.headers().get(header::LOCATION);
                    let location = location.and_then(|location| location.to_str().ok());
                    address = location
                        .and_then(|location| address.to(location))
                        .ok_or(Trouble::Elsewhere)?;
                }
                401 => return Err(Trouble::Refused),
                status => return Err(Trouble::Apple(status)),
            }
        }
        Err(Trouble::NotUnderstood)
    }
}

/// What the answer says about one thing there.
struct Answer<'a, 'input>(Node<'a, 'input>);

impl<'a, 'input> Answer<'a, 'input> {
    fn href(&self) -> Result<String, Trouble> {
        let href = child(self.0, DAV, "href").ok_or(Trouble::NotUnderstood)?;
        Ok(words(href).trim().to_owned())
    }

    /// Only if it is about the whole thing. Then it has no properties.
    fn status(&self) -> Result<Option<u16>, Trouble> {
        let status = child(self.0, DAV, "status");
        status
            .map(|status| code(status).ok_or(Trouble::NotUnderstood))
            .transpose()
    }

    /// One that Apple gave us. Those it didn't have come with another status.
    fn property(&self, space: &str, name: &str) -> Option<Node<'a, 'input>> {
        let mut parts = self.0.children().filter(|part| {
            let status = child(*part, DAV, "status").and_then(code);
            part.has_tag_name((DAV, "propstat")) && status == Some(200)
        });
        parts.find_map(|part| child(child(part, DAV, "prop")?, space, name))
    }

    fn file(&self) -> Option<String> {
        let file = self.property(CAL, "calendar-data").map(words)?;
        (!file.trim().is_empty()).then_some(file)
    }
}

/// Goes through a `multistatus`. Anything else isn't an empty list but a mistake.
fn answers<T>(text: &str, read: impl Fn(Answer) -> Result<T, Trouble>) -> Result<Vec<T>, Trouble> {
    let options = ParsingOptions {
        allow_dtd: false, // and with it no entities, and nothing from elsewhere
        nodes_limit: 200_000,
        ..ParsingOptions::default()
    };
    let document =
        Document::parse_with_options(text, options).map_err(|_| Trouble::NotUnderstood)?;
    let root = document.root_element();
    if !root.has_tag_name((DAV, "multistatus")) {
        return Err(Trouble::NotUnderstood);
    }
    let all = root
        .children()
        .filter(|one| one.has_tag_name((DAV, "response")));
    all.map(|one| read(Answer(one))).collect()
}

fn child<'a, 'input>(of: Node<'a, 'input>, space: &str, name: &str) -> Option<Node<'a, 'input>> {
    of.children().find(|one| one.has_tag_name((space, name)))
}

fn words(node: Node) -> String {
    let parts = node.children().filter(Node::is_text);
    parts.filter_map(|part| part.text()).collect()
}

/// `HTTP/1.1 200 OK`
fn code(status: Node) -> Option<u16> {
    words(status).split_whitespace().nth(1)?.parse().ok()
}

fn escaped(text: &str) -> String {
    let text = text.replace('&', "&amp;");
    text.replace('<', "&lt;").replace('>', "&gt;")
}
