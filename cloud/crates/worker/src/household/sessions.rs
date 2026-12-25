//! Parents' sessions: in the browser, and on their phones. Both begin at `/signin` (`signin.rs`),
//! after Access has said whose address it is.
use super::{
    credentials::{self, Caller, New},
    jobs, not_ready, people, push, sign_in_first,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, created, nothing, ok},
    door,
    fault::{Fault, must, not_found},
    runtime,
};
use api::{
    access::Kind,
    requests::{PhonesChange, PhonesRead},
    types::{ListPhoneSessionsAnswer, PhoneSelf, PhoneSession, PhoneSignedIn},
};
use base64ct::{Base64UrlUnpadded, Encoding};
use serde::{Deserialize, Serialize};
use serde_json::json;
use uuid::Uuid;

const DAY_S: i64 = 24 * 60 * 60;
pub const WEB_S: i64 = 30 * DAY_S;
const PHONE_S: i64 = 90 * DAY_S;
/// The app swaps its code at once.
const CODE_S: i64 = 2 * 60;

pub const STEPS: &[&str] = &["
    CREATE TABLE code (
        door TEXT PRIMARY KEY,
        adult TEXT NOT NULL REFERENCES adult (id),
        challenge TEXT NOT NULL, -- the hash of what only the app that asked knows
        until INTEGER NOT NULL
    ) STRICT;
"];

/// What a sign-in gives.
#[derive(Serialize, Deserialize)]
pub enum Gives {
    /// A session for the browser, in place of the one it had.
    Session { before: Option<String> },
    /// A code that the iPhone app swaps for its session.
    Code { challenge: String },
}

/// The session's token or the code, or nothing if no parent here has this address.
pub fn enter(change: &Change, address: &str, gives: Gives) -> Result<Option<String>, Fault> {
    let adult: Option<Uuid> = change.one(
        "SELECT json_quote(id) AS json FROM adult WHERE email = ?1->>'email' AND removed IS NULL",
        json!({"email": door::plain_address(address)}),
    )?;
    let Some(adult) = adult else {
        return Ok(None);
    };
    match gives {
        Gives::Session { before } => {
            if let Some(before) = before {
                credentials::remove(change, &[Kind::Adult], &before)?;
            }
            let (_, token) = session(change, Kind::Adult, adult, "", WEB_S)?;
            Ok(Some(token))
        }
        Gives::Code { challenge } => {
            let code = Base64UrlUnpadded::encode_string(&runtime::random::<32>()?);
            let door = door::of_code(&code);
            let until = (change.now.at + CODE_S).0;
            change.run(
                "INSERT INTO code (door, adult, challenge, until)
                 VALUES (?1->>'door', ?1->>'adult', ?1->>'challenge', ?1->>'until')",
                json!({"door": door, "adult": adult, "challenge": challenge, "until": until}),
            )?;
            credentials::open_door(change, &door, Some(until))?;
            jobs::clean_up_daily(change)?;
            Ok(Some(code))
        }
    }
}

fn session(
    change: &Change,
    kind: Kind,
    adult: Uuid,
    name: &str,
    lasts: i64,
) -> Result<(Uuid, String), Fault> {
    let new = New {
        kind,
        adult: Some(adult),
        device: None,
        scopes: &[],
        children: None,
        name,
        lasts: Some(lasts),
        public_key: None,
    };
    credentials::issue(change, &new)
}

/// The iPhone app's session for its code. The code is gone after this, whatever the answer.
pub fn swap(change: &Change, door: &str, challenge: &str, name: &str) -> Result<Answer, Fault> {
    #[derive(Deserialize)]
    struct Code {
        adult: Uuid,
        challenge: String,
        until: i64,
    }
    let code: Option<Code> = change
        .returning(
            "DELETE FROM code WHERE door = ?1->>'door'
             RETURNING json_object('adult', adult, 'challenge', challenge, 'until', until) AS json",
            json!({"door": door}),
        )?
        .pop();
    credentials::close_door(change, door)?;
    let good = |code: &Code| code.challenge == challenge && code.until > change.now.at.0;
    let Some(code) = code.filter(good) else {
        return Ok(bad_code().into()); // not a fault, which would bring the code back
    };
    let (id, token) = session(change, Kind::Phone, code.adult, name.trim(), PHONE_S)?;
    let session = must(phones(change, Some(id), id)?.pop())?;
    let me = people::me(change, code.adult, change.now.at.0)?;
    created(&PhoneSignedIn { me, session, token })
}

pub fn bad_code() -> Fault {
    sign_in_first()
}

pub fn sign_out(change: &Change, door: &str) -> Result<Answer, Fault> {
    credentials::remove(change, &[Kind::Adult], door)?;
    nothing()
}

pub fn read(look: &Look, caller: &Caller, wanted: PhonesRead) -> Result<Answer, Fault> {
    match wanted {
        PhonesRead::GetPhoneSession => ok(&PhoneSelf {
            me: people::my(look, caller)?,
            push_muted_until: push::muted(look, caller)?.muted_until,
            session: must(phones(look, Some(caller.id), caller.id)?.pop())?,
        }),
        PhonesRead::ListPhoneSessions => ok(&ListPhoneSessionsAnswer {
            items: phones(look, None, caller.id)?,
        }),
        PhonesRead::GetPushMute => ok(&push::muted(look, caller)?),
    }
}

pub fn change(change: &Change, caller: &Caller, wanted: PhonesChange) -> Result<Answer, Fault> {
    let phone = match wanted {
        PhonesChange::PhoneSignOut => caller.id,
        PhonesChange::RevokePhoneSession { phone_session_id } => phone_session_id,
        PhonesChange::CreatePhoneWebSession => return not_ready(),
        PhonesChange::RegisterPhonePush { body } => return push::register(change, caller, &body),
        PhonesChange::UnregisterPhonePush => return push::unregister(change, caller),
        PhonesChange::SetPushMute { body } => return push::mute(change, caller, &body),
        PhonesChange::PhoneSignIn { .. } => return Err(not_found()), // the Worker asks for it: `swap`
    };
    if credentials::remove(change, &[Kind::Phone], &phone.to_string())? {
        nothing()
    } else {
        Err(not_found())
    }
}

/// One phone or all of them, oldest first, as `current` sees them.
fn phones(look: &Look, only: Option<Uuid>, current: Uuid) -> Result<Vec<PhoneSession>, Fault> {
    look.rows(
        "SELECT json_object('id', credential.id, 'name', credential.name,
            'adultId', adult.id, 'adultName', adult.name,
            'createdAt', strftime('%FT%TZ', credential.created, 'unixepoch'),
            'expiresAt', strftime('%FT%TZ', until, 'unixepoch'),
            'lastUsedAt', strftime('%FT%TZ', used, 'unixepoch'),
            'current', json(iif(credential.id = ?1->>'current', 'true', 'false')),
            'pushRegistered', json(iif(EXISTS (SELECT 1 FROM push_address WHERE push_address.credential = credential.id), 'true', 'false'))) AS json
         FROM credential JOIN adult ON adult.id = credential.adult
         WHERE kind = 'phone' AND until > ?1->>'now' AND credential.id = coalesce(?1->>'only', credential.id)
         ORDER BY credential.created, credential.rowid",
        json!({"only": only, "current": current, "now": look.now.at.0}),
    )
}

/// Part of the daily cleanup.
pub fn clean(change: &Change) -> Result<(), Fault> {
    change.run(
        "DELETE FROM code WHERE until < ?1->>'now'",
        json!({"now": change.now.at.0}),
    )
}
