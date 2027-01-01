//! Who may come in, and as what: sessions, phones, wall screens, children's devices, programs and
//! assistants. Each has a door (`door.rs`), which the Directory has to know too.
use super::{
    Asked, Household, jobs,
    live::Topic,
    people, restore,
    work::{Change, Look},
};
use crate::{
    directory::{self, Door},
    door::{self, Shown, Signed},
    fault::{Fault, must},
    objects,
    runtime::{self, object, subtle},
    store::Store,
};
use api::access::Kind;
use base64ct::{Base64UrlUnpadded, Encoding};
use rules::{By, Moment, Now};
use serde::Deserialize;
use serde_json::json;
use sha2::{Digest, Sha256};
use std::fmt::Write;
use uuid::Uuid;
use wasm_bindgen::{JsCast, JsValue};
use wasm_bindgen_futures::JsFuture;

/// What needs a recent sign-in (`x-recent-auth`) needs one of the last ten minutes.
const RECENT_S: i64 = 10 * 60;
/// How far a device's clock and ours may be apart.
const SIGNATURE_S: i64 = 60;
/// Longer than any signature is good for.
const KEEP_NONCES_S: i64 = 5 * 60;
/// "Last used" is only this exact, so that not every request writes.
const USED_EVERY_S: i64 = 5 * 60;
const SEND_AGAIN_S: i64 = 30;

pub const STEPS: &[&str] = &["
    CREATE TABLE credential (
        id TEXT PRIMARY KEY,
        kind TEXT NOT NULL,
        door TEXT NOT NULL UNIQUE,
        public_key TEXT, -- of a child's device: a point on P-256, uncompressed, in base64url
        adult TEXT REFERENCES adult (id), -- whose it is, or for whom an assistant acts
        device TEXT REFERENCES credential (id), -- the child's device, or the parent's phone, that opened this page
        scopes TEXT NOT NULL, -- a JSON list
        children TEXT, -- a JSON list of those it may act for. Without one, all of them
        name TEXT NOT NULL,
        created INTEGER NOT NULL,
        signed_in INTEGER, -- when a parent last proved who they are
        until INTEGER,
        used INTEGER,
        CHECK ((public_key IS NOT NULL) = (kind = 'device')),
        CHECK (device IS NOT NULL OR kind <> 'device-web'),
        CHECK (device IS NULL OR kind IN ('device-web', 'adult')),
        CHECK (adult IS NOT NULL OR kind NOT IN ('adult', 'phone', 'assistant'))
    ) STRICT;
    CREATE INDEX credential_adult ON credential (adult);
    CREATE INDEX credential_device ON credential (device);

    CREATE TABLE nonce (
        device TEXT NOT NULL,
        nonce TEXT NOT NULL,
        until INTEGER NOT NULL,
        PRIMARY KEY (device, nonce)
    ) STRICT;

    -- What the Directory hasn't heard yet. Written together with the change, so a stop in between
    -- loses nothing.
    CREATE TABLE door_change (
        number INTEGER PRIMARY KEY AUTOINCREMENT,
        door TEXT NOT NULL,
        open INTEGER NOT NULL,
        until INTEGER
    ) STRICT;
", "
    -- The parent who paired or made it, whoever it acts for. Older ones don't say.
    ALTER TABLE credential ADD COLUMN maker TEXT REFERENCES adult (id);
", "
    -- The parent whose own wall screen it is. It isn't `adult`: what is done on it is still a child's doing.
    ALTER TABLE credential ADD COLUMN owner TEXT REFERENCES adult (id) CHECK (owner IS NULL OR kind = 'display');
"];

/// Whoever is asking. The household has checked it for this very request.
#[derive(Debug, Deserialize)]
pub struct Caller {
    /// The credential, not the person.
    pub id: Uuid,
    pub kind: Kind,
    /// The parent, for a parent's session, a phone or an assistant.
    pub adult: Option<Uuid>,
    /// For a child's page the device that opened it, and for the app's web view the parent's phone.
    device: Option<Uuid>,
    pub scopes: Vec<String>,
    children: Option<Vec<Uuid>>,
    pub signed_in: Option<i64>,
    pub until: Option<i64>,
    used: Option<i64>,
    /// The door of the waiting wall whose code they entered (`Asked::wall`).
    #[serde(skip)]
    pub wall: Option<String>,
}

impl Caller {
    /// A parent's own Claude, which has no credential here. Only for looking: nothing is ever done as this one.
    pub const fn for_claude(adult: Uuid) -> Self {
        Self {
            id: Uuid::nil(),
            kind: Kind::Assistant,
            adult: Some(adult),
            device: None,
            scopes: Vec::new(),
            children: None,
            signed_in: None,
            until: None,
            used: None,
            wall: None,
        }
    }

    pub fn may_act_for(&self, child: Uuid) -> bool {
        self.children
            .as_ref()
            .is_none_or(|children| children.contains(&child))
    }

    pub const fn is_for_all_children(&self) -> bool {
        self.children.is_none()
    }

    /// The one child of a device or of the page on it.
    pub fn child(&self) -> Result<Uuid, Fault> {
        must(
            self.children
                .as_ref()
                .and_then(|children| children.first().copied()),
        )
    }

    /// Who gets the recorded answer to a command. A child's page has a new session every day, and may
    /// still send what it couldn't send yesterday.
    pub fn same_as_before(&self) -> Uuid {
        self.device.unwrap_or(self.id)
    }

    /// Whether what they do counts as a parent's.
    pub const fn by(&self) -> By {
        match self.kind {
            Kind::Adult | Kind::Phone | Kind::Assistant => By::Parent,
            Kind::Display | Kind::Device | Kind::DeviceWeb | Kind::Service => By::Child,
        }
    }

    /// A parent in person, not an assistant that acts for one.
    pub const fn is_adult(&self) -> bool {
        matches!(self.kind, Kind::Adult | Kind::Phone)
    }

    pub const fn is_wall(&self) -> bool {
        matches!(self.kind, Kind::Display)
    }

    pub fn signed_in_recently(&self, now: &Now) -> bool {
        self.signed_in.is_some_and(|at| now.at.0 - at <= RECENT_S)
    }
}

/// Who shows this, if it still opens anything. A device's signature has been checked
/// (`signature_fits`); here it is used up.
pub fn find(store: &Store, now: &Now, asked: &Asked) -> Result<Option<Caller>, Fault> {
    let caller: Option<Caller> = store.one(
        "SELECT json_object('id', id, 'kind', kind, 'adult', adult, 'device', device, 'scopes', json(scopes),
            'children', json(children), 'signed_in', signed_in, 'until', until, 'used', used) AS json
         FROM credential WHERE door = ?1->>'door' AND (until IS NULL OR until > ?1->>'now')
            -- A device is out while its child is archived, and so is the page on it.
            AND (kind NOT IN ('device', 'device-web')
                OR children ->> '$[0]' IN (SELECT id FROM child WHERE archived IS NULL))",
        json!({"door": asked.shown.door(), "now": now.at.0}),
    )?;
    let Some(mut caller) = caller else {
        return Ok(None);
    };
    caller.wall.clone_from(&asked.wall);
    if let Shown::Signed(Signed { nonce, .. }) = &asked.shown {
        let new: Option<String> = store.one(
            "INSERT INTO nonce (device, nonce, until) VALUES (?1->>'device', ?1->>'nonce', ?1->>'until')
             ON CONFLICT DO NOTHING RETURNING json_quote(nonce) AS json",
            json!({"device": caller.id, "nonce": nonce, "until": now.at.0 + KEEP_NONCES_S}),
        )?;
        if new.is_none() {
            return Ok(None); // somebody sends a request again that they have seen
        }
    }
    if caller
        .used
        .is_none_or(|used| now.at.0 - used >= USED_EVERY_S)
    {
        store.run(
            "UPDATE credential SET used = ?1->>'now' WHERE id = ?1->>'id'",
            json!({"id": caller.id, "now": now.at.0}),
        )?;
    }
    Ok(Some(caller))
}

/// Whether the request is signed with the key of the device it names, just now. Anything that isn't
/// a signature has nothing to check here.
pub async fn signature_fits(store: &Store, asked: &Asked, at: Moment) -> Result<bool, Fault> {
    let Shown::Signed(signed) = &asked.shown else {
        return Ok(true);
    };
    let plain = |b: u8| b.is_ascii_alphanumeric() || b == b'-' || b == b'_';
    let nonce_fits = (16..=64).contains(&signed.nonce.len()) && signed.nonce.bytes().all(plain);
    let digits =
        signed.timestamp.len() <= 12 && signed.timestamp.bytes().all(|b| b.is_ascii_digit());
    let sent = signed.timestamp.parse::<i64>().ok().filter(|_| digits);
    let just_now = sent.is_some_and(|sent| (at.0 - sent).abs() <= SIGNATURE_S);
    let signature = Base64UrlUnpadded::decode_vec(&signed.signature);
    let Some(signature) = signature.ok().filter(|_| nonce_fits && just_now) else {
        return Ok(false);
    };
    let key: Option<String> = store.one(
        "SELECT json_quote(public_key) AS json FROM credential WHERE door = ?1->>'door' AND kind = 'device'",
        json!({"door": asked.shown.door()}),
    )?;
    let Some(Ok(key)) = key.map(|key| Base64UrlUnpadded::decode_vec(&key)) else {
        return Ok(false);
    };
    Ok(verify(&key, &signature, &canonical(asked, signed)?).await?)
}

/// The text that a device signs. The kid app makes the same.
fn canonical(asked: &Asked, signed: &Signed) -> Result<String, Fault> {
    let Asked {
        method,
        path,
        query,
        body,
        ..
    } = asked;
    let mut hash = String::new();
    for byte in Sha256::digest(body) {
        write!(hash, "{byte:02x}").map_err(|_| Fault::Broken)?;
    }
    let mark = if query.is_empty() { "" } else { "?" };
    let Signed {
        device,
        timestamp,
        nonce,
        ..
    } = signed;
    Ok(format!(
        "OPENCOZY-DEVICE-V1\n{method}\n/api{path}{mark}{query}\n{timestamp}\n{nonce}\n{hash}\n{device}"
    ))
}

/// Whether the holder of this key signed this text. An error is a key that isn't one.
pub async fn verify(key: &[u8], signature: &[u8], text: &str) -> Result<bool, JsValue> {
    let curve = object([
        ("name", "ECDSA".into()),
        ("namedCurve", "P-256".into()),
        ("hash", "SHA-256".into()),
    ])?;
    let key = js_sys::Uint8Array::from(key);
    let uses = js_sys::Array::of1(&"verify".into());
    let key = subtle()?.import_key_with_object("raw", &key, &curve, false, &uses)?;
    let key: web_sys::CryptoKey = JsFuture::from(key).await?.unchecked_into();
    let check = subtle()?.verify_with_object_and_u8_array_and_u8_array(
        &curve,
        &key,
        signature,
        text.as_bytes(),
    )?;
    Ok(JsFuture::from(check).await? == JsValue::TRUE)
}

/// A credential to make.
pub struct New<'a> {
    pub kind: Kind,
    pub adult: Option<Uuid>,
    /// The parent who pairs or makes it.
    pub maker: Option<Uuid>,
    /// The device or phone that opened this page. It ends together with it.
    pub device: Option<Uuid>,
    pub scopes: &'a [String],
    /// Those it may act for; `None` is all of them.
    pub children: Option<&'a [Uuid]>,
    pub name: &'a str,
    /// In seconds; `None` is until somebody removes it.
    pub lasts: Option<i64>,
    /// A device has a key where the others have a token.
    pub public_key: Option<&'a str>,
}

/// Its ID, and the token for whoever holds it. It is in no table: this is the only time it is seen.
pub fn issue(change: &Change, new: &New) -> Result<(Uuid, String), Fault> {
    let id = change.new_id()?;
    let (door, token) = match new.kind {
        Kind::Device => (door::of_device(id), String::new()),
        kind => door::new_token(kind, runtime::random()?),
    };
    add(change, id, new, &door)?;
    Ok((id, token))
}

/// Lets in whoever holds the token of this door.
pub fn add(change: &Change, id: Uuid, new: &New, door: &str) -> Result<(), Fault> {
    let now = change.now.at;
    let until = new.lasts.map(|lasts| (now + lasts).0);
    let signed_in = matches!(new.kind, Kind::Adult | Kind::Phone).then_some(now.0);
    change.run(
        "INSERT INTO credential (id, kind, door, public_key, adult, maker, device, scopes, children, name, created, signed_in, until)
         VALUES (?1->>'id', ?1->>'kind', ?1->>'door', ?1->>'public_key', ?1->>'adult', ?1->>'maker', ?1->>'device',
            ?1->>'scopes', ?1->>'children', ?1->>'name', ?1->>'now', ?1->>'signed_in', ?1->>'until')",
        json!({
            "id": id, "kind": new.kind, "door": door, "public_key": new.public_key, "adult": new.adult,
            "maker": new.maker, "device": new.device, "scopes": new.scopes, "children": new.children, "name": new.name, "now": now.0,
            "signed_in": signed_in, "until": until,
        }),
    )?;
    if until.is_some() {
        jobs::clean_up_daily(change)?;
    }
    change.tell(Topic::Credentials, None);
    open_door(change, door, until)
}

/// From now on this wall screen is this parent's own.
pub fn give(change: &Change, wall: Uuid, owner: Uuid) -> Result<(), Fault> {
    change.run(
        "UPDATE credential SET owner = ?1->>'owner' WHERE id = ?1->>'wall'",
        json!({"wall": wall, "owner": owner}),
    )
}

/// Every credential, with its door.
pub fn all(look: &Look) -> Result<Vec<(Uuid, Kind, String)>, Fault> {
    look.rows(
        "SELECT json_array(id, kind, door) AS json FROM credential",
        json!({}),
    )
}

/// Ends the credential with this ID or door, if it is of one of these kinds, and what was opened by it.
/// Whoever holds one is out with their next request, and their live updates end. Says whether there was any.
pub fn remove(change: &Change, kinds: &[Kind], of: &str) -> Result<bool, Fault> {
    let one = change.rows(
        "SELECT json_quote(id) AS json FROM credential
         WHERE ?1->>'of' IN (id, door) AND kind IN (SELECT value FROM json_each(?1->'kinds'))",
        json!({"of": of, "kinds": kinds}),
    )?;
    end(change, &one)
}

/// Everything that this parent has or that acts for them, and their own wall screens.
pub fn all_of(look: &Look, adult: Uuid) -> Result<Vec<Uuid>, Fault> {
    look.rows(
        "SELECT json_quote(id) AS json FROM credential WHERE ?1->>'adult' IN (adult, owner)",
        json!({"adult": adult}),
    )
}

/// Ends all of that.
pub fn remove_all_of(change: &Change, adult: Uuid) -> Result<bool, Fault> {
    let theirs = all_of(change, adult)?;
    end(change, &theirs)
}

/// Ends the walls, children's devices and keys that this parent paired or made.
pub fn remove_made_by(change: &Change, adult: Uuid) -> Result<bool, Fault> {
    let made = change.rows(
        "SELECT json_quote(id) AS json FROM credential WHERE maker = ?1->>'adult'",
        json!({"adult": adult}),
    )?;
    end(change, &made)
}

/// Ends the pages that this device or phone has opened, and not itself.
pub fn close_pages(change: &Change, of: Uuid) -> Result<bool, Fault> {
    let pages = change.rows(
        "SELECT json_quote(id) AS json FROM credential WHERE device = ?1->>'of'",
        json!({"of": of}),
    )?;
    end(change, &pages)
}

/// Ends this parent's sessions in other browsers. The web view of a phone's app belongs to the phone.
pub fn close_other_browsers(change: &Change, caller: &Caller) -> Result<bool, Fault> {
    let others = change.rows(
        "SELECT json_quote(id) AS json FROM credential
         WHERE kind = 'adult' AND adult = ?1->>'adult' AND device IS NULL AND id <> ?1->>'id'",
        json!({"adult": caller.adult, "id": caller.id}),
    )?;
    end(change, &others)
}

/// Whatever was opened by one of them goes with it, so nobody who removes one has to think of that.
fn end(change: &Change, those: &[Uuid]) -> Result<bool, Fault> {
    #[derive(Deserialize)]
    struct Ended {
        id: Uuid,
        door: String,
    }
    let ended: Vec<Ended> = change.returning(
        "DELETE FROM credential
         WHERE id IN (SELECT value FROM json_each(?1->'those')) OR device IN (SELECT value FROM json_each(?1->'those'))
         RETURNING json_object('id', id, 'door', door) AS json",
        json!({"those": those}),
    )?;
    for Ended { id, door } in &ended {
        close_door(change, door)?;
        change.ended(*id);
    }
    change.tell(Topic::Credentials, None);
    Ok(!ended.is_empty())
}

/// Opens all of their doors again.
pub fn open_all(change: &Change) -> Result<(), Fault> {
    change.run(
        "INSERT INTO door_change (door, open, until) SELECT door, 1, until FROM credential WHERE true",
        json!({}),
    )
}

/// From now on this door leads here, until that second.
pub fn open_door(change: &Change, door: &str, until: Option<i64>) -> Result<(), Fault> {
    door_change(change, door, true, until)
}

pub fn close_door(change: &Change, door: &str) -> Result<(), Fault> {
    door_change(change, door, false, None)
}

fn door_change(change: &Change, door: &str, open: bool, until: Option<i64>) -> Result<(), Fault> {
    change.run(
        "INSERT INTO door_change (door, open, until) VALUES (?1->>'door', ?1->>'open', ?1->>'until')",
        json!({"door": door, "open": open, "until": until}),
    )?;
    change.doors_changed();
    // It is sent as soon as this is stored. The job is for when that fails.
    change.later(jobs::Kind::SendDoors, "", change.now.at + SEND_AGAIN_S)
}

/// Tells the Directory about every door it hasn't heard of. Two of these can run at once, and one can arrive after
/// it was given up and sent again: the Directory knows by the numbers what it has.
pub async fn send_doors(household: &Household) -> Result<(), Fault> {
    let doors: Vec<Door> = household.store.rows(
        "SELECT json_object('number', number, 'key', door, 'open', json(iif(open, 'true', 'false')), 'until', until) AS json
         FROM door_change ORDER BY number",
        json!({}),
    )?;
    let Some(last) = doors.last().map(|door| door.number) else {
        return Ok(());
    };
    let call = directory::Call::Doors {
        household: people::id(&household.store)?,
        store: must(household.state.id().name())?,
        doors,
    };
    let answer = objects::in_time(objects::directory(&household.env, &call)).await?;
    if let directory::Reply::Moved = answer {
        return restore::stop(household).await;
    }
    household.store.run(
        "DELETE FROM door_change WHERE number <= ?1->>'last'",
        json!({"last": last}),
    )
}

/// Part of the daily cleanup.
pub fn clean(change: &Change) -> Result<(), Fault> {
    let now = json!({"now": change.now.at.0});
    // Their doors have the same end, and the Directory throws those away by itself.
    let ended: Vec<Uuid> = change.returning(
        "DELETE FROM credential WHERE until < ?1->>'now' RETURNING json_quote(id) AS json",
        now.clone(),
    )?;
    ended.into_iter().for_each(|id| change.ended(id));
    change.run("DELETE FROM nonce WHERE until < ?1->>'now'", now)
}
