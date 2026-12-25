//! Google accounts that a parent connected, so that their calendars can be read. The way there and back goes
//! through Google's own page in the parent's browser. What stays is a token that opens the account's
//! calendars, sealed. `calendar.rs` has the calendars themselves, also those that come from here.
use super::{
    Asked, Household, calendar,
    credentials::Caller,
    jobs::Kind,
    live::Topic,
    push::{self, What},
    wanted,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, created, nothing, ok, onward},
    fault::{Fault, must, not_found, refuse, stale},
    google::{self, Google, Listed},
    runtime::{hash, random},
    settings,
};
use api::{
    requests::{CalendarChange, CalendarRead, Request as Wanted},
    types::{
        CalendarErrorCode as Why, CalendarSourceProvider, GoogleCalendar, GoogleCalendarList,
        GoogleConnectStart, GoogleConnection, GoogleConnectionList, NewGoogleCalendar,
    },
};
use base64ct::{Base64UrlUnpadded, Encoding};
use jiff::civil::Date;
use rules::{Now, ics};
use serde::Deserialize;
use serde_json::json;
use std::collections::BTreeMap;
use uuid::Uuid;

const MOST_ACCOUNTS: usize = 10;
/// How long a parent has on Google's page.
const START_S: i64 = 10 * 60;
/// How long we try to give a permission back.
const LEAVE_S: i64 = 24 * 60 * 60;

/// What is sealed under which name.
const TOKEN: &str = "google";
const VERIFIER: &str = "google-start";

pub const STEPS: &[&str] = &["
    CREATE TABLE google_account (
        id TEXT PRIMARY KEY,
        who TEXT NOT NULL UNIQUE, -- Google's ID for it
        email TEXT NOT NULL,
        adult TEXT NOT NULL REFERENCES adult (id), -- who connected it last: it goes when they are removed
        token TEXT NOT NULL, -- sealed: it opens the account's calendars
        refused INTEGER NOT NULL DEFAULT 0 CHECK (refused IN (0, 1)), -- Google doesn't take the token any more
        version INTEGER NOT NULL DEFAULT 1,
        created INTEGER NOT NULL
    ) STRICT;

    -- A calendar of `calendar.rs` that is read through an account.
    CREATE TABLE google_calendar (
        calendar TEXT PRIMARY KEY REFERENCES calendar (id) ON DELETE CASCADE,
        account TEXT NOT NULL REFERENCES google_account (id),
        google_id TEXT NOT NULL UNIQUE -- the same for everybody it is shared with
    ) STRICT;
    CREATE INDEX google_calendar_account ON google_calendar (account);

    -- A parent is on Google's page. Only the session that went there can come back, once.
    CREATE TABLE google_start (
        session TEXT PRIMARY KEY REFERENCES credential (id) ON DELETE CASCADE,
        state TEXT NOT NULL, -- a hash of what comes back
        verifier TEXT NOT NULL, -- sealed: what the code can't be used without
        until INTEGER NOT NULL
    ) STRICT;

    -- A permission that Google has yet to hear is over.
    CREATE TABLE google_leave (
        id TEXT PRIMARY KEY, -- the account's
        who TEXT NOT NULL,
        token TEXT NOT NULL, -- sealed
        until INTEGER NOT NULL
    ) STRICT;
"];

pub fn change(change: &Change, caller: &Caller, wanted: CalendarChange) -> Result<Answer, Fault> {
    match wanted {
        CalendarChange::ConnectGoogle => connect(change, caller),
        CalendarChange::DisconnectGoogle {
            connection_id,
            query,
        } => {
            if account(change, connection_id)?.version != query.expected_version {
                return Err(stale("account"));
            }
            disconnect(change, connection_id)?;
            nothing()
        }
        CalendarChange::FollowGoogleCalendar {
            connection_id,
            body,
        } => follow(change, caller, connection_id, &body),
        _ => must(None),
    }
}

/// Google's page for this browser. Another one that it opened before counts no more.
fn connect(change: &Change, caller: &Caller) -> Result<Answer, Fault> {
    let Some(google) = Google::from(change.env) else {
        return refuse(422, "not_configured", "Google isn't set up here yet.");
    };
    let new = || random::<32>().map(|bytes| Base64UrlUnpadded::encode_string(&bytes));
    let (state, verifier) = (new()?, new()?);
    let place = hash(&state);
    change.run(
        "INSERT OR REPLACE INTO google_start (session, state, verifier, until)
         VALUES (?1->>'session', ?1->>'state', ?1->>'verifier', ?1->>'until')",
        json!({
            "session": caller.id, "state": place, "until": change.now.at.0 + START_S,
            "verifier": change.seal(VERIFIER)?.close_text(&place, &verifier)?,
        }),
    )?;
    super::jobs::clean_up_daily(change)?;
    ok(&GoogleConnectStart {
        authorize_url: google.page(&state, &verifier)?,
    })
}

/// What the code from Google can't be used without, if it was this browser that went there. Only once.
fn come_back(change: &Change, caller: &Caller, state: &str) -> Result<Option<String>, Fault> {
    let place = hash(state);
    let verifier: Option<String> = change
        .returning(
            "DELETE FROM google_start
             WHERE session = ?1->>'session' AND state = ?1->>'state' AND until > ?1->>'now'
             RETURNING json_quote(verifier) AS json",
            json!({"session": caller.id, "state": place, "now": change.now.at.0}),
        )?
        .pop();
    let open = |sealed: String| change.seal(VERIFIER)?.open_text(&place, &sealed);
    verifier.map(open).transpose()
}

/// What Google said about a request that can't be answered without it.
enum Heard {
    /// A parent came back from Google's page. `Err` is how the calendars screen knows why it didn't work.
    Back(Result<google::Account, &'static str>),
    Calendars(Vec<Listed>),
}

/// A request that needs Google's word first.
pub async fn answer(household: &Household, asked: &Asked) -> Result<Answer, Fault> {
    let now = household.now()?;
    let (operation, parameters, caller) = household.admit(asked, &now)?;
    let heard = match wanted(asked, operation, &parameters)? {
        Wanted::CalendarRead(CalendarRead::GoogleCallback { query }) => {
            let state = query.state.unwrap_or_default();
            let verifier = household.change(&now, |change| come_back(change, &caller, &state))?;
            let google = Google::from(&household.env);
            Heard::Back(
                match (verifier, query.error.as_deref(), query.code, google) {
                    (None, ..) => Err("expired"),
                    (_, Some("access_denied"), ..) => Err("denied"),
                    (Some(verifier), None, Some(code), Some(google)) => {
                        google.account(&code, &verifier).await?
                    }
                    _ => Err("failed"),
                },
            )
        }
        Wanted::CalendarRead(CalendarRead::ListGoogleCalendars { connection_id }) => {
            own(&Look::new(&household.store, &now), &caller, connection_id)?;
            let all = match open(household, connection_id).await? {
                Ok((google, access)) => google.calendars(&access).await?,
                Err(why) => Err(why),
            };
            match all {
                Ok(all) => Heard::Calendars(all),
                Err(Why::TokenExpired) => return reconnect(),
                Err(_) => {
                    let words = "Google can't be reached at the moment. Try again in a minute.";
                    return refuse(502, "google_unavailable", words);
                }
            }
        }
        _ => return must(None),
    };
    // Other calls ran while Google thought about it, and whoever asked can be out by now.
    let now = household.now()?;
    let (.., caller) = household.admit(asked, &now)?;
    household.change(&now, |change| match heard {
        Heard::Back(Ok(account)) => keep(change, &caller, &account),
        Heard::Back(Err(why)) => Ok(Answer {
            code: Some(why.into()),
            ..onward(format!("/calendars?google={why}"))
        }),
        Heard::Calendars(all) => {
            let followed = followed(change)?;
            let calendars = all.into_iter().map(|one| GoogleCalendar {
                calendar_id: followed.get(&one.id).copied(),
                google_id: one.id,
                name: one.name,
                primary: one.primary,
            });
            ok(&GoogleCalendarList {
                calendars: calendars.collect(),
            })
        }
    })
}

/// A parent said yes on Google's page. For an account that is already here, its new token takes the place of
/// the old one, and its calendars are read again at once.
fn keep(change: &Change, caller: &Caller, account: &google::Account) -> Result<Answer, Fault> {
    let adult = must(caller.adult)?;
    let known: Option<Uuid> = change.one(
        "SELECT json_quote(id) AS json FROM google_account WHERE who = ?1->>'who'",
        json!({"who": account.who}),
    )?;
    let id = known.map_or_else(|| change.new_id(), Ok)?;
    let token = change
        .seal(TOKEN)?
        .close_text(&id.to_string(), &account.token)?;
    // Google takes back all that an account allowed us, so an old one that is still to go must stay now.
    change.run(
        "DELETE FROM google_leave WHERE who = ?1->>'who'",
        json!({"who": account.who}),
    )?;
    if known.is_none() && accounts(change)?.len() >= MOST_ACCOUNTS {
        leave_later(change, id, &account.who, &token)?;
        return Ok(onward("/calendars?google=too_many".into()));
    }
    change.run(
        "INSERT INTO google_account (id, who, email, adult, token, created)
         VALUES (?1->>'id', ?1->>'who', ?1->>'email', ?1->>'adult', ?1->>'token', ?1->>'now')
         ON CONFLICT DO UPDATE SET email = excluded.email, adult = excluded.adult, token = excluded.token,
            refused = 0, version = version + 1",
        json!({
            "id": id, "who": account.who, "email": account.email, "adult": adult, "token": token,
            "now": change.now.at.0,
        }),
    )?;
    let calendars: Vec<Uuid> = change.rows(
        "SELECT json_quote(calendar) AS json FROM google_calendar WHERE account = ?1->>'id'",
        json!({"id": id}),
    )?;
    for calendar in calendars {
        change.later(Kind::FetchCalendar, &calendar.to_string(), change.now.at)?;
    }
    change.tell(Topic::Calendar, None);
    Ok(onward(format!(
        "/calendars?google=connected&connection={id}"
    )))
}

/// Its token is gone from here at once, except from the job that gives the permission back.
fn disconnect(change: &Change, id: Uuid) -> Result<(), Fault> {
    change.run(
        "DELETE FROM calendar WHERE id IN (SELECT calendar FROM google_calendar WHERE account = ?1->>'id')",
        json!({"id": id}),
    )?;
    let gone: Vec<(String, String)> = change.returning(
        "DELETE FROM google_account WHERE id = ?1->>'id' RETURNING json_array(who, token) AS json",
        json!({"id": id}),
    )?;
    for (who, token) in gone {
        leave_later(change, id, &who, &token)?;
    }
    change.tell(Topic::Calendar, None);
    Ok(())
}

/// What a parent connected is their own permission, so it goes with them.
pub fn disconnect_all_of(change: &Change, adult: Uuid) -> Result<(), Fault> {
    let theirs: Vec<Uuid> = change.rows(
        "SELECT json_quote(id) AS json FROM google_account WHERE adult = ?1->>'adult'",
        json!({"adult": adult}),
    )?;
    theirs.into_iter().try_for_each(|id| disconnect(change, id))
}

fn leave_later(change: &Change, id: Uuid, who: &str, sealed: &str) -> Result<(), Fault> {
    let now = change.now.at;
    change.run(
        "INSERT INTO google_leave (id, who, token, until)
         VALUES (?1->>'id', ?1->>'who', ?1->>'token', ?1->>'until')",
        json!({"id": id, "who": who, "token": sealed, "until": (now + LEAVE_S).0}),
    )?;
    change.later(Kind::LeaveGoogle, &id.to_string(), now)
}

/// The job: tells Google that a permission is over. After a day without an answer we only forget it.
pub async fn leave(household: &Household, key: &str) -> Result<(), Fault> {
    let now = household.now()?;
    let sealed: Option<String> = Look::new(&household.store, &now).one(
        "SELECT json_quote(token) AS json FROM google_leave WHERE id = ?1->>'id' AND until > ?1->>'now'",
        json!({"id": key, "now": now.at.0}),
    )?;
    if let (Some(sealed), Some(google)) = (sealed, Google::from(&household.env)) {
        let token = household.seal(TOKEN)?.open_text(key, &sealed)?;
        if !google.leave(&token).await? {
            return refuse(502, "google_unavailable", "Google can't be reached.");
        }
    }
    household.store.run(
        "DELETE FROM google_leave WHERE id = ?1->>'id'",
        json!({"id": key}),
    )
}

fn follow(
    change: &Change,
    caller: &Caller,
    account: Uuid,
    body: &NewGoogleCalendar,
) -> Result<Answer, Fault> {
    if own(change, caller, account)?.needs_reconnect {
        return reconnect();
    }
    calendar::room_for_one(change)?;
    if followed(change)?.contains_key(&body.google_id) {
        return calendar::exists();
    }
    let id = change.new_id()?;
    calendar::add(
        change,
        id,
        json!({
            "provider": CalendarSourceProvider::Google, "name": body.name.trim(), "color": body.color,
            "shown": body.show_on_display,
        }),
    )?;
    change.run(
        "INSERT INTO google_calendar (calendar, account, google_id)
         VALUES (?1->>'calendar', ?1->>'account', ?1->>'google')",
        json!({"calendar": id, "account": account, "google": body.google_id}),
    )?;
    change.later(Kind::FetchCalendar, &id.to_string(), change.now.at)?;
    change.tell(Topic::Calendar, None);
    created(&calendar::source(change, id)?)
}

fn reconnect<T>() -> Result<T, Fault> {
    let words = "Google asks for a new sign-in. Connect this account again.";
    refuse(422, "reconnect_needed", words)
}

/// What Google calls each calendar that the family follows, and which one it is here.
fn followed(look: &Look) -> Result<BTreeMap<String, Uuid>, Fault> {
    let all: Vec<(String, Uuid)> = look.rows(
        "SELECT json_array(google_id, calendar) AS json FROM google_calendar",
        json!({}),
    )?;
    Ok(all.into_iter().collect())
}

pub fn list(change: &Change) -> Result<Answer, Fault> {
    ok(&GoogleConnectionList {
        enabled: settings::Google::from(change.env).is_some(),
        connections: accounts(change)?,
    })
}

fn account(look: &Look, id: Uuid) -> Result<GoogleConnection, Fault> {
    let mut all = accounts(look)?.into_iter();
    all.find(|one| one.id == id).ok_or_else(not_found)
}

/// The same for who picks from its calendars. What else is in there isn't the other parent's to read.
fn own(look: &Look, caller: &Caller, id: Uuid) -> Result<GoogleConnection, Fault> {
    let account = account(look, id)?;
    if caller.adult != Some(account.made_by.id) {
        let words = "Only the parent who connected this account can choose its calendars.";
        return refuse(403, "not_yours", words);
    }
    Ok(account)
}

fn accounts(look: &Look) -> Result<Vec<GoogleConnection>, Fault> {
    look.rows(
        "SELECT json_object('id', id, 'email', email, 'needsReconnect', json(iif(refused, 'true', 'false')),
            'madeBy', json((SELECT json_object('id', adult.id, 'name', adult.name) FROM adult WHERE adult.id = google_account.adult)),
            'version', version,
            'calendars', (SELECT count(*) FROM google_calendar WHERE account = google_account.id)) AS json
         FROM google_account ORDER BY email COLLATE NOCASE, id",
        json!({}),
    )
}

/// How `calendar.rs` finds what a calendar is at Google.
#[derive(Clone, Deserialize)]
pub struct Followed {
    pub account: Uuid,
    pub google_id: String,
    /// Google doesn't take the account's token any more, so nobody asks until a parent connects it again.
    pub refused: bool,
}

/// What is on in a calendar.
pub async fn events(
    household: &Household,
    of: &Followed,
    now: &Now,
    days: (Date, Date),
) -> Result<Result<ics::Calendar, Why>, Fault> {
    match open(household, of.account).await? {
        Ok((google, access)) => google.events(&access, &of.google_id, &now.zone, days).await,
        Err(why) => Ok(Err(why)),
    }
}

/// Opens an account for the next few seconds. When Google doesn't take its token any more, that is stored,
/// so nothing asks again, and parents hear it once.
async fn open(
    household: &Household,
    account: Uuid,
) -> Result<Result<(Google, String), Why>, Fault> {
    let sealed: Option<String> = Look::new(&household.store, &household.now()?).one(
        "SELECT json_quote(token) AS json FROM google_account WHERE id = ?1->>'id' AND NOT refused",
        json!({"id": account}),
    )?;
    let Some(sealed) = sealed else {
        return Ok(Err(Why::TokenExpired));
    };
    let Some(google) = Google::from(&household.env) else {
        return Ok(Err(Why::Timeout)); // the settings are gone, and may come back
    };
    let token = household
        .seal(TOKEN)?
        .open_text(&account.to_string(), &sealed)?;
    let access = google.access(&token).await?;
    if access == Err(Why::TokenExpired) {
        household.change(&household.now()?, |change| {
            let known: Vec<i64> = change.returning(
                // Unless a parent has connected it again meanwhile.
                "UPDATE google_account SET refused = 1
                 WHERE id = ?1->>'id' AND token = ?1->>'token' AND NOT refused RETURNING '1' AS json",
                json!({"id": account, "token": sealed}),
            )?;
            if known.is_empty() {
                return Ok(());
            }
            change.tell(Topic::Calendar, None);
            push::parents(change, What::GoogleRefused(account))
        })?;
    }
    Ok(access.map(|access| (google, access)))
}

/// Part of the daily cleanup.
pub fn clean(change: &Change) -> Result<(), Fault> {
    change.run(
        "DELETE FROM google_start WHERE until <= ?1->>'now'",
        json!({"now": change.now.at.0}),
    )
}
