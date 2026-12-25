//! Asking Google for what a parent allowed: who they are, which calendars they have, and what is on. Nothing
//! here changes anything at Google, except giving the permission back. No token, no code and nothing that
//! Google answers is in an error or the log.
use crate::{
    fault::{Fault, must},
    runtime::{hash, read},
    settings,
};
use api::types::CalendarErrorCode as Why;
use base64ct::{Base64UrlUnpadded, Encoding};
use jiff::{Timestamp, civil::Date, tz::TimeZone};
use rules::{
    Moment,
    day::{add_days, start_of},
    ics::{Calendar, Event, Span, When},
};
use serde::{Deserialize, de::DeserializeOwned};
use serde_json::Value;
use worker::{
    AbortSignal, Env, Fetch, Headers, Method, Request, RequestInit, RequestRedirect, Url,
};

/// The one permission: to see calendars. Beside it only who the account is.
const SCOPE: &str = "https://www.googleapis.com/auth/calendar.readonly";
const API: &str = "https://www.googleapis.com/calendar/v3/";
/// For everything that is asked at once. The other jobs of this household wait meanwhile.
const PATIENCE_MS: u32 = 10_000;
const LARGEST: usize = 5 * 1024 * 1024;
const MOST_PAGES: usize = 5;
const MOST_CALENDARS: usize = 500;
const MOST_EVENTS: usize = 2_000;
const LONGEST_NAME: usize = 200;

/// One conversation with Google.
pub struct Google {
    ours: settings::Google,
    limit: AbortSignal,
}

/// An account that a parent connected.
pub struct Account {
    /// Google's own ID for it. It stays when the address changes.
    pub who: String,
    pub email: String,
    /// Opens it from now on, until somebody takes the permission back.
    pub token: String,
}

/// A calendar that an account can read.
pub struct Listed {
    pub id: String,
    pub name: String,
    pub primary: bool,
}

impl Google {
    /// `None` when it isn't set up.
    pub fn from(env: &Env) -> Option<Self> {
        Some(Self {
            ours: settings::Google::from(env)?,
            limit: web_sys::AbortSignal::timeout_with_u32(PATIENCE_MS).into(),
        })
    }

    /// Google's page where a parent says yes. Only whoever has the text behind `verifier` can use what comes
    /// back. It always asks, because Google gives a token that lasts only then.
    pub fn page(&self, state: &str, verifier: &str) -> Result<String, Fault> {
        let fields = [
            ("client_id", &*self.ours.id),
            ("redirect_uri", &self.ours.back),
            ("response_type", "code"),
            ("scope", &format!("{SCOPE} openid email")),
            ("state", state),
            ("code_challenge", &hash(verifier)),
            ("code_challenge_method", "S256"),
            ("access_type", "offline"),
            ("prompt", "consent"),
            ("include_granted_scopes", "false"),
        ];
        let page =
            Url::parse_with_params("https://accounts.google.com/o/oauth2/v2/auth", fields).ok();
        Ok(must(page)?.into())
    }

    /// The account behind the code that a parent came back with. `Err` is what the calendars screen says.
    pub async fn account(
        &self,
        code: &str,
        verifier: &str,
    ) -> Result<Result<Account, &'static str>, Fault> {
        #[derive(Deserialize)]
        struct Given {
            scope: String,
            refresh_token: String,
            id_token: String,
        }
        #[derive(Deserialize)]
        struct Who {
            sub: String,
            email: String,
        }
        let fields = [
            ("grant_type", "authorization_code"),
            ("code", code),
            ("code_verifier", verifier),
            ("redirect_uri", &self.ours.back),
        ];
        let Some((200, given)) = self.post("token", &fields).await? else {
            return Ok(Err("failed"));
        };
        let Ok(given) = serde_json::from_slice::<Given>(&given) else {
            return Ok(Err("failed"));
        };
        if !given.scope.split(' ').any(|scope| scope == SCOPE) {
            return Ok(Err("scope_missing"));
        }
        // It comes from Google itself and not through the browser, so its signature says nothing more.
        let who = given.id_token.split('.').nth(1).unwrap_or_default();
        let who = Base64UrlUnpadded::decode_vec(who).unwrap_or_default();
        let Ok(Who { sub, email }) = serde_json::from_slice(&who) else {
            return Ok(Err("failed"));
        };
        Ok(Ok(Account {
            who: sub,
            email,
            token: given.refresh_token,
        }))
    }

    /// Opens an account for an hour. This isn't stored: it is asked for each time. `TokenExpired` means that
    /// Google doesn't take the account's token any more, and only a parent can change that.
    pub async fn access(&self, token: &str) -> Result<Result<String, Why>, Fault> {
        #[derive(Deserialize)]
        struct Given {
            access_token: String,
        }
        #[derive(Deserialize)]
        struct No {
            error: String,
        }
        let fields = [("grant_type", "refresh_token"), ("refresh_token", token)];
        let (status, said) = match self.post("token", &fields).await? {
            Some(answer) => answer,
            None => return Ok(Err(Why::Timeout)),
        };
        if status == 200 {
            let given = serde_json::from_slice::<Given>(&said);
            return Ok(given
                .map(|given| given.access_token)
                .map_err(|_| Why::Timeout));
        }
        let over = ["invalid_grant", "unauthorized_client"];
        let no = serde_json::from_slice::<No>(&said);
        Ok(Err(match status {
            400 | 401 if no.as_ref().is_ok_and(|no| over.contains(&&*no.error)) => {
                Why::TokenExpired
            }
            429 => Why::RateLimited,
            _ => Why::Timeout,
        }))
    }

    /// Gives the permission back. Whether that is done: Google says 400 when it was before.
    pub async fn leave(&self, token: &str) -> Result<bool, Fault> {
        let answer = self.post("revoke", &[("token", token)]).await?;
        Ok(matches!(answer, Some((200 | 400, _))))
    }

    /// The calendars that an account can read, its own first.
    pub async fn calendars(&self, access: &str) -> Result<Result<Vec<Listed>, Why>, Fault> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Item {
            id: String,
            summary: Option<String>,
            /// What this account calls it.
            summary_override: Option<String>,
            #[serde(default)]
            primary: bool,
        }
        let mut address = must(Url::parse(&format!("{API}users/me/calendarList")).ok())?;
        address.query_pairs_mut().extend_pairs([
            ("minAccessRole", "reader"),
            ("maxResults", "250"),
            (
                "fields",
                "nextPageToken,items(id,summary,summaryOverride,primary)",
            ),
        ]);
        let all: Vec<Item> = match self.pages(access, &address, MOST_CALENDARS).await? {
            Ok((all, _)) => all,
            Err(why) => return Ok(Err(why)),
        };
        let mut all: Vec<Listed> = all
            .into_iter()
            .map(|one| Listed {
                name: words(one.summary_override.or(one.summary)).unwrap_or_default(),
                id: one.id,
                primary: one.primary,
            })
            .collect();
        all.sort_by_cached_key(|one| (!one.primary, one.name.to_lowercase()));
        Ok(Ok(all))
    }

    /// What is on in a calendar from `from` to before `to`, in the form that a calendar file has too. Google
    /// is only asked for what is needed, so places, descriptions and guests never come here.
    pub async fn events(
        &self,
        access: &str,
        calendar: &str,
        zone: &TimeZone,
        (from, to): (Date, Date),
    ) -> Result<Result<Calendar, Why>, Fault> {
        let mut address = must(Url::parse(API).ok())?;
        must(address.path_segments_mut().ok())?
            .pop_if_empty()
            .extend(["calendars", calendar, "events"]);
        // A day more at each end, because whole days are where the calendar is.
        let time = |day| must(Timestamp::from_second(start_of(day, zone).0).ok());
        address.query_pairs_mut().extend_pairs([
            ("timeMin", &*time(add_days(from, -1))?.to_string()),
            ("timeMax", &time(add_days(to, 1))?.to_string()),
            ("singleEvents", "true"), // each time that something repeats
            ("orderBy", "startTime"),
            ("maxResults", "2000"),
            ("maxAttendees", "1"), // of more than one, only whose calendar it is
            (
                "fields",
                "nextPageToken,items(id,status,summary,visibility,recurringEventId,start,end,originalStartTime,attendees(self,responseStatus))",
            ),
        ]);
        let (all, too_much) = match self.pages(access, &address, MOST_EVENTS).await? {
            Ok(all) => all,
            Err(why) => return Ok(Err(why)),
        };
        let events = all.into_iter().filter_map(event);
        let events = events.filter(|event| event.span.touches(from, to, zone));
        Ok(Ok(Calendar {
            events: events.collect(),
            too_much,
        }))
    }

    /// All items of a list, and whether some were left out. An item that can't be read is, silently.
    async fn pages<T: DeserializeOwned>(
        &self,
        access: &str,
        address: &Url,
        most: usize,
    ) -> Result<Result<(Vec<T>, bool), Why>, Fault> {
        #[derive(Deserialize)]
        #[serde(rename_all = "camelCase")]
        struct Page {
            #[serde(default)]
            items: Vec<Value>,
            next_page_token: Option<String>,
        }
        let mut all = Vec::new();
        let mut address = address.clone();
        let first = address.query().unwrap_or_default().to_owned();
        for _ in 0..MOST_PAGES {
            let page = match self.get(access, &address).await? {
                Ok(page) => page,
                Err(why) => return Ok(Err(why)),
            };
            let Ok(Page {
                items,
                next_page_token,
            }) = serde_json::from_slice(&page)
            else {
                return Ok(Err(Why::InvalidCalendar));
            };
            all.extend(
                items
                    .into_iter()
                    .filter_map(|item| serde_json::from_value(item).ok()),
            );
            let Some(next) = next_page_token.filter(|_| all.len() <= most) else {
                let too_much = all.len() > most;
                all.truncate(most);
                return Ok(Ok((all, too_much)));
            };
            address.set_query(Some(&first));
            address.query_pairs_mut().append_pair("pageToken", &next);
        }
        Ok(Ok((all, true)))
    }

    async fn get(&self, access: &str, address: &Url) -> Result<Result<Vec<u8>, Why>, Fault> {
        let headers = Headers::new();
        headers.set("authorization", &format!("Bearer {access}"))?;
        let mut asked = RequestInit::new();
        asked.with_headers(headers);
        let Some((status, said)) = self.ask(address.as_str(), &mut asked).await? else {
            return Ok(Err(Why::Timeout));
        };
        Ok(match status {
            200 => Ok(said),
            403 if too_often(&said) => Err(Why::RateLimited),
            403 => Err(Why::AccessDenied),
            404 | 410 => Err(Why::NotFound),
            429 => Err(Why::RateLimited),
            // 401 too: the token is seconds old. If the permission is gone, the next one isn't given.
            401 | 500.. => Err(Why::Timeout),
            _ => Err(Why::InvalidCalendar),
        })
    }

    /// Asks where the tokens are, as our client.
    async fn post(
        &self,
        path: &str,
        fields: &[(&str, &str)],
    ) -> Result<Option<(u16, Vec<u8>)>, Fault> {
        let mut form = must(Url::parse_with_params("https://oauth2.googleapis.com/", fields).ok())?;
        if path == "token" {
            form.query_pairs_mut()
                .append_pair("client_id", &self.ours.id)
                .append_pair("client_secret", &self.ours.secret);
        }
        let headers = Headers::new();
        headers.set("content-type", "application/x-www-form-urlencoded")?;
        let mut asked = RequestInit::new();
        asked
            .with_method(Method::Post)
            .with_headers(headers)
            .with_body(form.query().map(Into::into));
        let address = format!("https://oauth2.googleapis.com/{path}");
        self.ask(&address, &mut asked).await
    }

    /// The status and what came with it, or `None` if there was no whole answer in time.
    async fn ask(
        &self,
        address: &str,
        asked: &mut RequestInit,
    ) -> Result<Option<(u16, Vec<u8>)>, Fault> {
        asked.with_redirect(RequestRedirect::Manual); // which would take a token elsewhere
        let asked = Request::new_with_init(address, asked)?;
        let Ok(mut answer) = Fetch::Request(asked).send_with_signal(&self.limit).await else {
            return Ok(None);
        };
        let status = answer.status_code();
        let said = match answer.stream() {
            Ok(body) => read(body, LARGEST).await.ok().flatten(),
            Err(_) => Some(Vec::new()), // there is none
        };
        Ok(said.map(|said| (status, said)))
    }
}

/// Google says 403 both for a calendar that isn't theirs any more and for asking too often.
fn too_often(said: &[u8]) -> bool {
    let said: Value = serde_json::from_slice(said).unwrap_or_default();
    let reason = said.pointer("/error/errors/0/reason");
    let reason = reason.and_then(Value::as_str).unwrap_or_default();
    ["rateLimitExceeded", "userRateLimitExceeded"].contains(&reason)
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Item {
    id: String,
    #[serde(default)]
    status: String,
    summary: Option<String>,
    #[serde(default)]
    visibility: String,
    /// For one time of something that repeats: what repeats.
    recurring_event_id: Option<String>,
    start: Time,
    end: Option<Time>,
    /// When this time was first meant to start. It stays when it is moved.
    original_start_time: Option<Time>,
    #[serde(default)]
    attendees: Vec<Attendee>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Attendee {
    /// Whose calendar it is.
    #[serde(rename = "self", default)]
    own: bool,
    #[serde(default)]
    response_status: String,
}

/// A day or a time.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Time {
    date: Option<Date>,
    date_time: Option<Timestamp>,
}

impl Time {
    fn when(&self) -> Option<When> {
        let at = self.date_time.map(|at| When::At(Moment(at.as_second())));
        self.date.map(When::Day).or(at)
    }
}

/// `None` for one that was canceled, or whose time isn't clear, and for an invitation that they said no to or
/// haven't answered: anybody can send one.
fn event(item: Item) -> Option<Event> {
    let not_theirs =
        |one: &Attendee| one.own && ["declined", "needsAction"].contains(&&*one.response_status);
    if item.status == "cancelled" || item.attendees.iter().any(not_theirs) {
        return None;
    }
    let end = item.end.as_ref().and_then(Time::when);
    let span = match (item.start.when()?, end) {
        (When::Day(start), Some(When::Day(end))) if end > start => Span::Days(start, end),
        (When::Day(start), _) => Span::Days(start, add_days(start, 1)),
        (When::At(start), Some(When::At(end))) if end > start => Span::Time(start, end),
        (When::At(start), _) => Span::Time(start, start),
    };
    let time = match &item.recurring_event_id {
        Some(_) => Some(item.original_start_time?.when()?),
        None => None,
    };
    // What its owner marked as private is only time.
    let open = ["", "default", "public"].contains(&&*item.visibility);
    Some(Event {
        uid: item.recurring_event_id.unwrap_or(item.id),
        time,
        span,
        title: words(item.summary).filter(|_| open),
        tentative: item.status == "tentative",
    })
}

/// Somebody else's words, on one line and not too long.
fn words(text: Option<String>) -> Option<String> {
    let plain: String = text?.chars().filter(|c| !c.is_control()).collect();
    let short: String = plain.trim().chars().take(LONGEST_NAME).collect();
    Some(short.trim_end().to_owned()).filter(|short| !short.is_empty())
}
