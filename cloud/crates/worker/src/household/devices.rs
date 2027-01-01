//! Children's iPads and iPhones: pairing them, what each hears about itself, and the child's page that
//! it opens. A device signs each request with a key that never leaves it (`credentials.rs`).
use super::{
    Household,
    credentials::{self, Caller, New},
    jobs,
    live::Topic,
    locks, people,
    push::{self, What},
    work::{Change, Look, timestamp},
};
use crate::{
    answer::{Answer, created, nothing, ok},
    door,
    fault::{Fault, must, not_found, refuse, refused},
    runtime, settings,
};
use api::{
    access::Kind,
    requests::{DevicesChange, DevicesRead},
    types::{
        CreateDeviceWebSessionAnswer, Device, DeviceHousehold, DevicePairRequest,
        DevicePairingOffer, DeviceSelf, Devices, GetDeviceWebSessionAnswer, Platform,
        UpdateDeviceBody,
    },
};
use base64ct::{Base64, Base64UrlUnpadded, Encoding};
use qrcodegen::{QrCode, QrCodeEcc};
use rules::Moment;
use serde::Deserialize;
use serde_json::json;
use uuid::Uuid;

/// How long a parent's offer to pair a device is good for.
const OFFER_S: i64 = 5 * 60;
/// The app opens its link at once.
const LINK_S: i64 = 60;
/// How many links a device gets in that time.
const LINKS: i64 = 10;
/// How long the page then works. The app gets a new link when it ends.
pub const PAGE_S: i64 = DAY_S;
/// A device asks every few minutes while it is on and online. After this long, parents hear that it doesn't.
const SILENT_S: i64 = 3 * DAY_S;
/// From then on parents see when the app on a device ends.
const APP_ENDS_SOON_S: i64 = 30 * DAY_S;
const DAY_S: i64 = 24 * 60 * 60;
/// What a locked device shows until a parent writes something else.
const LOCKED: &str = concat!(
    "Earn time on the chore board, then spend your points in ",
    env!("APP_NAME"),
    "."
);

pub const STEPS: &[&str] = &["
    -- What a credential doesn't say about a child's device.
    CREATE TABLE device (
        id TEXT PRIMARY KEY REFERENCES credential (id) ON DELETE CASCADE,
        platform TEXT NOT NULL CHECK (platform IN ('ios', 'android'))
    ) STRICT;

    -- A parent's offer to pair a device: a token for the camera and a code to type. One of them works, once.
    CREATE TABLE pairing (
        id TEXT PRIMARY KEY,
        child TEXT NOT NULL REFERENCES child (id),
        token TEXT NOT NULL UNIQUE, -- both are doors
        code TEXT NOT NULL UNIQUE,
        until INTEGER NOT NULL
    ) STRICT;

    -- Links that open the child's page. A used one stays until it has ended, so that they can be counted.
    CREATE TABLE link (
        door TEXT PRIMARY KEY,
        device TEXT NOT NULL REFERENCES credential (id) ON DELETE CASCADE,
        until INTEGER NOT NULL,
        used INTEGER NOT NULL DEFAULT 0
    ) STRICT;
    CREATE INDEX link_device ON link (device);

    CREATE TABLE lock_message (one INTEGER PRIMARY KEY CHECK (one = 1), words TEXT NOT NULL) STRICT;
", "
    -- Parents were told that it is silent, and it isn't back.
    ALTER TABLE device ADD COLUMN silent INTEGER NOT NULL DEFAULT 0 CHECK (silent IN (0, 1));
", "
    ALTER TABLE pairing ADD COLUMN maker TEXT REFERENCES adult (id);
"];

pub fn read(look: &Look, caller: &Caller, wanted: DevicesRead) -> Result<Answer, Fault> {
    match wanted {
        DevicesRead::ListDevices => ok(&Devices {
            default_lock_message: LOCKED.into(),
            devices: listed(look)?,
            lock_message: lock_message(look)?,
        }),
        DevicesRead::GetDevice => ok(&itself(look, caller.id)?),
        DevicesRead::GetDeviceWebSession => {
            #[derive(Deserialize)]
            struct Page {
                child: Uuid,
                until: jiff::Timestamp,
            }
            let page: Option<Page> = look.one(
                "SELECT json_object('child', children ->> '$[0]',
                    'until', strftime('%FT%TZ', until, 'unixepoch')) AS json
                 FROM credential WHERE id = ?1->>'id'",
                json!({"id": caller.id}),
            )?;
            let Page { child, until } = must(page)?;
            ok(&GetDeviceWebSessionAnswer {
                child: people::child(look, child)?,
                expires_at: until,
                household: household(look)?,
            })
        }
    }
}

pub fn change(change: &Change, caller: &Caller, wanted: DevicesChange) -> Result<Answer, Fault> {
    match wanted {
        DevicesChange::CreateDevicePairing { body } => offer(change, caller, body.child_id),
        DevicesChange::UpdateDevice { device_id, body } => update(change, device_id, body),
        DevicesChange::RevokeDevice { device_id } => {
            one(change, device_id)?;
            credentials::remove(change, &[Kind::Device], &device_id.to_string())?;
            nothing()
        }
        DevicesChange::SetLockMessage { body } => {
            set_lock_message(change, body.lock_message.as_deref())
        }
        DevicesChange::CreateDeviceWebSession => link(change, caller.id),
        DevicesChange::ReportDeviceLock { body } => locks::heard(change, caller, &body),
        DevicesChange::RegisterDevicePush { body } => push::register(change, caller, &body),
        DevicesChange::UnregisterDevicePush => push::unregister(change, caller),
        DevicesChange::PairDevice { .. } => Err(not_found()), // the Worker answers it: `front.rs`
    }
}

/// Offers to pair a device for this child. Only this answer shows the token and the code.
fn offer(change: &Change, caller: &Caller, child: Uuid) -> Result<Answer, Fault> {
    people::live_child(change, child)?;
    let id = change.new_id()?;
    let token = new_token()?;
    let code = door::new_code(8)?;
    let doors = [door::of_pairing_token(&token), door::of_pairing_code(&code)];
    let until = change.now.at + OFFER_S;
    change.run(
        "INSERT INTO pairing (id, child, maker, token, code, until)
         VALUES (?1->>'id', ?1->>'child', ?1->>'maker', ?1->>'$.doors[0]', ?1->>'$.doors[1]', ?1->>'until')",
        json!({"id": id, "child": child, "maker": caller.adult, "doors": doors, "until": until.0}),
    )?;
    for door in &doors {
        credentials::open_door(change, door, Some(until.0))?;
    }
    jobs::clean_up_daily(change)?;

    let host = must(settings::host(change.env))?; // a name, and perhaps a port
    let origin = format!("https%3A%2F%2F{}", host.replace(':', "%3A"));
    let qr_payload = format!("opencozy-pair:v1?origin={origin}&token={token}");
    let qr = must(QrCode::encode_text(&qr_payload, QrCodeEcc::Medium).ok())?;
    let dark = |x, y| if qr.get_module(x, y) { '1' } else { '0' };
    let (first, second) = must(code.split_at_checked(4))?;
    created(&DevicePairingOffer {
        code: format!("{first}-{second}"),
        expires_at: timestamp(until)?,
        id,
        qr_modules: (0..qr.size())
            .map(|y| (0..qr.size()).map(|x| dark(x, y)).collect())
            .collect(),
        qr_payload,
        token,
    })
}

/// Ends the offers of this parent that no device has used yet.
pub fn withdraw_offers(change: &Change, of: Uuid) -> Result<(), Fault> {
    let doors: Vec<[String; 2]> = change.returning(
        "DELETE FROM pairing WHERE maker = ?1->>'of' RETURNING json_array(token, code) AS json",
        json!({"of": of}),
    )?;
    for door in doors.iter().flatten() {
        credentials::close_door(change, door)?;
    }
    Ok(())
}

/// The door of the offer that a new device names.
pub fn offered(wanted: &DevicePairRequest) -> Result<String, Fault> {
    match (&wanted.token, &wanted.code) {
        (Some(token), None) => Ok(door::of_pairing_token(token)),
        (None, Some(code)) => Ok(door::of_pairing_code(code)),
        _ => refuse(400, "invalid_request", "Send a pairing token or a code."),
    }
}

/// Whatever is wrong with an offer, whoever tries one hears the same.
pub fn unavailable() -> Fault {
    let words = "This pairing isn't available. Ask an adult for a new code.";
    refused(409, "pairing_unavailable", words)
}

/// A new device has an offer and a key. It proves that the key is its own by signing the offer with it.
pub async fn pair(household: &Household, wanted: &DevicePairRequest) -> Result<Answer, Fault> {
    let door = offered(wanted)?;
    let key = Base64::decode_vec(&wanted.public_key).unwrap_or_default();
    if key.len() != 65 || key.first() != Some(&4) {
        let words = "The public key has to be an uncompressed P-256 point.";
        return refuse(400, "invalid_request", words);
    }
    let name = wanted.name.trim();
    if name.is_empty() {
        return refuse(400, "invalid_request", "Give the device a name.");
    }
    let secret = must(wanted.token.as_ref().or(wanted.code.as_ref()))?;
    // Both as they were sent.
    let text = format!("OPENCOZY-PAIR-V1\n{secret}\n{}", wanted.public_key);
    let proof = Base64UrlUnpadded::decode_vec(&wanted.proof).unwrap_or_default();
    // An error is a key that isn't one.
    if !matches!(credentials::verify(&key, &proof, &text).await, Ok(true)) {
        return Err(unavailable());
    }
    let key = Base64UrlUnpadded::encode_string(&key);
    household
        .once(|change| paired(change, &door, &key, name, wanted.platform))
        .await
}

fn paired(
    change: &Change,
    door: &str,
    key: &str,
    name: &str,
    platform: Platform,
) -> Result<Answer, Fault> {
    #[derive(Deserialize)]
    struct Offer {
        child: Uuid,
        maker: Option<Uuid>,
        doors: [String; 2],
    }
    let known: Option<Uuid> = change.one(
        "SELECT json_quote(id) AS json FROM credential WHERE public_key = ?1->>'key'",
        json!({"key": key}),
    )?;
    let offer: Vec<Offer> = change.returning(
        "DELETE FROM pairing WHERE ?1->>'door' IN (token, code) AND until > ?1->>'now'
         RETURNING json_object('child', child, 'maker', maker, 'doors', json_array(token, code)) AS json",
        json!({"door": door, "now": change.now.at.0}),
    )?;
    let offer = offer.into_iter().next().filter(|_| known.is_none());
    let Offer {
        child,
        maker,
        doors,
    } = offer.ok_or_else(unavailable)?;
    people::live_child(change, child).map_err(|_| unavailable())?;
    for door in &doors {
        credentials::close_door(change, door)?;
    }
    let new = New {
        kind: Kind::Device,
        adult: None,
        maker,
        device: None,
        scopes: &[],
        children: Some(&[child]),
        name,
        lasts: None,
        public_key: Some(key),
    };
    let (id, _) = credentials::issue(change, &new)?;
    add(change, id, platform)?;
    created(&itself(change, id)?)
}

/// The rest of a new device, whose credential is there.
pub fn add(change: &Change, id: Uuid, platform: Platform) -> Result<(), Fault> {
    change.run(
        "INSERT INTO device (id, platform) VALUES (?1->>'id', ?1->>'platform')",
        json!({"id": id, "platform": platform}),
    )?;
    listen_for(change, id, change.now.at + SILENT_S)
}

fn listen_for(change: &Change, id: Uuid, next: Moment) -> Result<(), Fault> {
    change.later(jobs::Kind::DeviceSilent, &id.to_string(), next)
}

/// The job: parents are told once that a device is silent, and again only after it came back.
pub fn silent(change: &Change, id: &str) -> Result<(), Fault> {
    #[derive(Deserialize)]
    struct Heard {
        id: Uuid,
        last: i64,
        told: bool,
        /// Without a child it is refused, so its silence says nothing.
        has_child: bool,
    }
    let heard: Option<Heard> = change.one(
        "SELECT json_object('id', device.id, 'last', coalesce(credential.used, credential.created),
            'told', json(iif(silent, 'true', 'false')), 'has_child', json(iif(child.id IS NULL, 'false', 'true'))) AS json
         FROM device JOIN credential ON credential.id = device.id
            LEFT JOIN child ON child.id = children ->> '$[0]' AND archived IS NULL
         WHERE device.id = ?1->>'id'",
        json!({"id": id}),
    )?;
    let Some(heard) = heard else {
        return Ok(()); // it was removed
    };
    let due = Moment(heard.last) + SILENT_S;
    let silent = due <= change.now.at;
    if silent && heard.has_child && !heard.told {
        push::parents(change, What::DeviceSilent(heard.id))?;
    }
    change.run(
        "UPDATE device SET silent = ?1->>'silent' WHERE id = ?1->>'id'",
        json!({"id": heard.id, "silent": i64::from(silent && (heard.has_child || heard.told))}),
    )?;
    let next = if silent { change.now.at + DAY_S } else { due };
    listen_for(change, heard.id, next)
}

/// Renames a device, or gives it to another child. The page that shows the child before ends.
fn update(change: &Change, id: Uuid, wanted: UpdateDeviceBody) -> Result<Answer, Fault> {
    let before = one(change, id)?;
    let name = wanted.name.unwrap_or(before.name);
    if name.trim().is_empty() {
        return refuse(422, "name_required", "Give the device a name.");
    }
    if let Some(child) = wanted.child_id {
        if people::live_child(change, child).is_err() {
            return refuse(422, "no_such_child", "Choose a child of this household.");
        }
        credentials::close_pages(change, id)?;
        push::device(change, id)?; // it locks, and asks what the new child has
    }
    change.run(
        "UPDATE credential SET name = ?1->>'name',
            children = iif(?1->>'child' IS NULL, children, json_array(?1->>'child'))
         WHERE id = ?1->>'id'",
        json!({"id": id, "name": name.trim(), "child": wanted.child_id}),
    )?;
    change.tell(Topic::Credentials, None);
    ok(&one(change, id)?)
}

fn set_lock_message(change: &Change, words: Option<&str>) -> Result<Answer, Fault> {
    change.run("DELETE FROM lock_message", json!({}))?;
    if let Some(words) = words.map(str::trim) {
        if words.is_empty() {
            let words = "Write a message, or use the default.";
            return refuse(422, "message_required", words);
        }
        change.run(
            "INSERT INTO lock_message (one, words) VALUES (1, ?1->>'words')",
            json!({"words": words}),
        )?;
    }
    change.tell(Topic::Credentials, None);
    nothing()
}

/// A link that opens the child's page on this device, once.
fn link(change: &Change, device: Uuid) -> Result<Answer, Fault> {
    let lately: Option<i64> = change.one(
        "SELECT CAST(count(*) AS TEXT) AS json FROM link
         WHERE device = ?1->>'device' AND until > ?1->>'now'",
        json!({"device": device, "now": change.now.at.0}),
    )?;
    if must(lately)? >= LINKS {
        let words = "Too many requests. Try again in a minute.";
        return refuse(429, "too_many_requests", words);
    }
    let token = new_token()?;
    let door = door::of_link(&token);
    let until = change.now.at + LINK_S;
    change.run(
        "INSERT INTO link (door, device, until) VALUES (?1->>'door', ?1->>'device', ?1->>'until')",
        json!({"door": door, "device": device, "until": until.0}),
    )?;
    credentials::open_door(change, &door, Some(until.0))?;
    jobs::clean_up_daily(change)?;
    created(&CreateDeviceWebSessionAnswer {
        expires_at: timestamp(until)?,
        url: format!("/device/session?token={token}"),
    })
}

/// The token of the child's page for the link behind this door, if it still opens one.
pub fn open_page(change: &Change, door: &str) -> Result<Option<String>, Fault> {
    let device: Option<Uuid> = change
        .returning(
            "UPDATE link SET used = 1 WHERE door = ?1->>'door' AND used = 0 AND until > ?1->>'now'
             RETURNING json_quote(device) AS json",
            json!({"door": door, "now": change.now.at.0}),
        )?
        .pop();
    let Some(device) = device else {
        return Ok(None);
    };
    credentials::close_door(change, door)?;
    let Device { child, name, .. } = one(change, device)?;
    let Some(child) = child else {
        return Ok(None); // archived since
    };
    let new = New {
        kind: Kind::DeviceWeb,
        adult: None,
        maker: None,
        device: Some(device),
        scopes: &[],
        children: Some(&[child.id]),
        name: &name,
        lasts: Some(PAGE_S),
        public_key: None,
    };
    let (_, token) = credentials::issue(change, &new)?;
    Ok(Some(token))
}

fn new_token() -> Result<String, Fault> {
    let random = runtime::random::<32>()?;
    Ok(Base64UrlUnpadded::encode_string(&random))
}

/// What a device hears about itself. Every sync starts with it.
fn itself(look: &Look, device: Uuid) -> Result<DeviceSelf, Fault> {
    Ok(DeviceSelf {
        device: one(look, device)?,
        household: household(look)?,
        server_time: look.time()?,
    })
}

fn household(look: &Look) -> Result<DeviceHousehold, Fault> {
    let household = people::household(look)?;
    Ok(DeviceHousehold {
        id: household.id,
        lock_message: lock_message(look)?.unwrap_or_else(|| LOCKED.into()),
        name: household.name,
        time_zone: household.time_zone,
    })
}

/// The family's own words, if they have any.
fn lock_message(look: &Look) -> Result<Option<String>, Fault> {
    look.one(
        "SELECT json_quote(words) AS json FROM lock_message",
        json!({}),
    )
}

fn one(look: &Look, id: Uuid) -> Result<Device, Fault> {
    devices(look, Some(id))?.pop().ok_or_else(not_found)
}

/// The devices of this child.
pub fn of_child(look: &Look, child: Uuid) -> Result<Vec<Uuid>, Fault> {
    look.rows(
        "SELECT json_quote(id) AS json FROM credential WHERE kind = 'device' AND children ->> '$[0]' = ?1->>'child'",
        json!({"child": child}),
    )
}

/// All of them, and what each says about its lock.
fn listed(look: &Look) -> Result<Vec<Device>, Fault> {
    let mut devices = devices(look, None)?;
    for device in &mut devices {
        if let Some(child) = &device.child {
            device.lock = locks::shown(look, device.id, child.id)?;
        }
    }
    Ok(devices)
}

/// One of them or all, newest first. One whose child is archived has none.
fn devices(look: &Look, only: Option<Uuid>) -> Result<Vec<Device>, Fault> {
    look.rows(
        "SELECT json_set(
            json_patch('{}', json_object('id', device.id, 'name', credential.name, 'platform', platform,
                'madeBy', json((SELECT json_object('id', adult.id, 'name', adult.name) FROM adult WHERE adult.id = maker)),
                'pairedAt', strftime('%FT%TZ', credential.created, 'unixepoch'),
                'lastSeenAt', strftime('%FT%TZ', used, 'unixepoch'),
                'appEndsAt', (SELECT strftime('%FT%TZ', at, 'unixepoch') FROM ending
                    WHERE ending.credential = device.id AND at < ?1->>'soon'))),
            '$.child', json(iif(child.id IS NULL, 'null',
                json_object('id', child.id, 'name', child.name, 'color', color)))) AS json
         FROM device JOIN credential ON credential.id = device.id
            LEFT JOIN child ON child.id = children ->> '$[0]' AND archived IS NULL
         WHERE device.id = coalesce(?1->>'only', device.id)
         ORDER BY credential.created DESC, credential.rowid DESC",
        json!({"only": only, "soon": (look.now.at + APP_ENDS_SOON_S).0}),
    )
}

/// Part of the daily cleanup.
pub fn clean(change: &Change) -> Result<(), Fault> {
    let now = json!({"now": change.now.at.0});
    change.run("DELETE FROM pairing WHERE until < ?1->>'now'", now.clone())?;
    change.run("DELETE FROM link WHERE until < ?1->>'now'", now)
}
