//! Notifications: to parents, when something needs them, to a child on their own device, and silent ones that
//! wake it. Whoever has news calls `parents`, `child` or `device` in the middle of a change. That only writes
//! jobs, so they are stored together with the change, and nobody waits for Apple.
//!
//! Apple can read what we send, so it names nobody and nothing: no child, TV, chore or reward. A parent's phone
//! asks for the real words before it shows them (`notices.rs`).
use super::{
    Household,
    credentials::Caller,
    devices,
    ending::{self, Thing},
    inbox,
    jobs::Kind,
    live::Topic,
    screen_time, tvs, wakes,
    work::{Change, Look},
};
use crate::{
    APP_NAME,
    answer::{Answer, nothing, ok},
    apple::{self, Notification, Sent},
    fault::{Fault, must, refuse},
    runtime::{hash, now_ms},
};
use api::types::{InboxItemKind, PushMute, PushRegistration, SetPushMuteBody};
use rules::Moment;
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::panic::Location;
use uuid::Uuid;

const HOUR_S: i64 = 60 * 60;
const DAY_S: i64 = 24 * HOUR_S;
/// News older than this isn't sent any more, and Apple doesn't keep it longer for a phone that is off.
const NEWS_S: i64 = DAY_S;
/// A device that wakes later than this has asked by itself.
const WAKE_S: i64 = HOUR_S;
/// A TV that is on asks a child for only this long: somebody has probably answered by then.
const TV_ASKS_S: i64 = 10 * 60;
/// Apple's proof is good for an hour.
const PROOF_MS: i64 = 50 * 60 * 1000;
const LONGEST_MUTE_S: i64 = 90 * DAY_S;

pub const STEPS: &[&str] = &["
    -- Where Apple finds the app of a parent's phone or a child's device. It goes with the credential, so
    -- whoever is signed out or removed gets nothing more.
    CREATE TABLE push_address (
        credential TEXT PRIMARY KEY REFERENCES credential (id) ON DELETE CASCADE,
        token TEXT NOT NULL, -- sealed
        hash TEXT NOT NULL UNIQUE, -- of the token: one app is in one place
        environment TEXT NOT NULL CHECK (environment IN ('development', 'production')),
        registered INTEGER NOT NULL
    ) STRICT;
    CREATE TABLE push_mute (
        adult TEXT PRIMARY KEY REFERENCES adult (id),
        until INTEGER NOT NULL
    ) STRICT;
    -- What shows Apple that we are the sender, sealed. There is at most one row.
    CREATE TABLE push_proof (
        one INTEGER PRIMARY KEY CHECK (one = 1),
        proof TEXT NOT NULL,
        made INTEGER NOT NULL -- in milliseconds
    ) STRICT;
", "
    -- An alarm that a parent hasn't heard, because they had no phone for it. They hear it on their next one.
    CREATE TABLE push_held (
        adult TEXT NOT NULL REFERENCES adult (id),
        what TEXT NOT NULL,
        PRIMARY KEY (adult, what)
    ) STRICT;
"];

/// What somebody hears about.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
#[allow(
    dead_code,
    reason = "the areas that tell parents something come one by one"
)]
pub enum What {
    /// This item came into the inbox.
    Asked(Uuid),
    /// The same without a sound: a TV asks who is watching, and a child can answer it on their own device.
    AskedQuietly(Uuid),
    /// This item left the inbox: its notification goes away, silently. `inbox.rs` says so after a
    /// parent's answer, and `people.rs` when a child is archived. An area that takes one back says it itself.
    Answered(Uuid),
    /// This child's device hasn't been heard from for days.
    DeviceSilent(Uuid),
    /// Nothing is locked on this child's device: a parent has to do something on it.
    NotLocked(Uuid),
    /// This child's device locked only a while after its time was over.
    LockedLate(Uuid),
    /// The house stopped asking who may watch, and asks again.
    HouseSilent,
    HouseBack,
    /// This wall screen turned up on another network.
    WallMoved(Uuid),
    BackupFailed,
    /// The operator added this parent.
    ParentAdded(Uuid),
    /// Google doesn't let us read the calendars of this account any more.
    GoogleRefused(Uuid),
    /// This ends soon: of the phone or the child's device with this credential.
    Ends(Thing, Uuid),
    /// A child started this TV session with their own time.
    WatchesOwn(Uuid),
    /// For the devices of this child, and for nobody else.
    Child(Uuid, ForChild),
}

/// What a child reads on their own device. None of it opens an iPad: the silent ones go out as well, and
/// the app then asks what is true. Those that say that iPad time is over also lock it: they carry when it was
/// over, and iOS starts the app's extension for them even if somebody swiped the app away.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ForChild {
    /// The TV time that they are watching with in this session is over in five minutes.
    TvEnding(Uuid),
    /// A TV asks who is watching with this question, and they could start their own time.
    TvAsks(Uuid),
    /// A parent's answer to "Ask for more time".
    TimeGiven,
    TimeRefused,
    /// A parent ended the iPad time that ran, or only what was to come after it.
    TimeOver,
    LaterTimeOver,
    /// `TimeOver` once more and without a sound, because the first one may be lost. With when the parent did it.
    StillOver(i64),
    /// The iPad time ran out. Without a sound.
    TimeUp,
}

impl What {
    /// It is said only once, so it waits for a parent who has no phone yet or has muted it. It is dropped
    /// when it isn't true any more.
    const fn is_alarm(self) -> bool {
        matches!(
            self,
            Self::HouseSilent
                | Self::WallMoved(_)
                | Self::BackupFailed
                | Self::ParentAdded(_)
                | Self::NotLocked(_)
                | Self::Ends(Thing::ChildsApp, _)
        )
    }

    /// It only goes to the list of notifications: no sound, and the screen stays dark.
    const fn is_quiet(self) -> bool {
        matches!(
            self,
            Self::AskedQuietly(_) | Self::Child(_, ForChild::StillOver(_) | ForChild::TimeUp)
        )
    }

    /// Whether an alarm is still true, however long it has waited. Most other news doesn't wait.
    fn still_true(self, look: &Look) -> Result<bool, Fault> {
        let (sql, id) = match self {
            // Whoever removed the house's key knows that it is silent.
            Self::HouseSilent => (
                "SELECT 'true' AS json FROM house WHERE told = 1 AND EXISTS (
                    SELECT 1 FROM credential, json_each(scopes) WHERE kind = 'service' AND value = 'tv:gate')",
                None,
            ),
            Self::BackupFailed => ("SELECT 'true' AS json FROM backup WHERE told = 1", None),
            // It is back when it has used only networks from before on a later day.
            Self::WallMoved(wall) => (
                "SELECT 'true' AS json FROM wall_network WHERE wall = ?1->>'id'
                    AND rowid = (SELECT max(rowid) FROM wall_network WHERE wall = ?1->>'id')
                    AND used = (SELECT max(used) FROM wall_network WHERE wall = ?1->>'id')",
                Some(wall),
            ),
            Self::ParentAdded(parent) => (
                "SELECT 'true' AS json FROM adult WHERE id = ?1->>'id' AND removed IS NULL",
                Some(parent),
            ),
            Self::NotLocked(device) => (
                "SELECT 'true' AS json FROM device_lock WHERE device = ?1->>'id' AND state IN ('no_permission', 'needs_apps')",
                Some(device),
            ),
            Self::WatchesOwn(session) => return Ok(tvs::watching_own(look, session)?.is_some()),
            _ => return Ok(true),
        };
        let there: Option<bool> = look.one(sql, json!({"id": id}))?;
        Ok(there.is_some())
    }
}

/// A notification on its way: the key of its job.
#[derive(Serialize, Deserialize)]
struct Message {
    /// The credential of the phone or the device.
    to: Uuid,
    /// Without one it only wakes the app.
    what: Option<What>,
    /// When it was news, or when the mute ends that it waits for.
    at: i64,
}

/// Tells every parent's phone. An alarm waits for the parents who have none.
pub fn parents(change: &Change, what: What) -> Result<(), Fault> {
    parents_at(change, what, change.now.at)
}

/// The same, as news of that time.
pub fn parents_at(change: &Change, what: What, at: Moment) -> Result<(), Fault> {
    let phones: Vec<Uuid> = change.rows(
        "SELECT json_quote(credential) AS json FROM push_address
         JOIN credential ON credential.id = push_address.credential WHERE kind = 'phone'",
        json!({}),
    )?;
    for phone in phones {
        send_later(change, phone, Some(what), at)?;
    }
    if what.is_alarm() {
        hold(change, what)?;
    }
    Ok(())
}

/// Tells only this phone or device, as news of that time. Says whether it gets notifications.
pub fn phone(change: &Change, phone: Uuid, what: What, at: Moment) -> Result<bool, Fault> {
    let there: Option<bool> = change.one(
        "SELECT 'true' AS json FROM push_address WHERE credential = ?1->>'phone'",
        json!({"phone": phone}),
    )?;
    if there.is_some() {
        send_later(change, phone, Some(what), at)?;
    }
    Ok(there.is_some())
}

/// Keeps an alarm for every parent without a phone that gets notifications, until `register`.
fn hold(change: &Change, what: What) -> Result<(), Fault> {
    let about = match what {
        What::ParentAdded(parent) => Some(parent), // they know
        _ => None,
    };
    change.run(
        "INSERT INTO push_held (adult, what)
         SELECT id, ?1->>'what' FROM adult WHERE removed IS NULL AND id IS NOT ?1->>'about' AND NOT EXISTS (
            SELECT 1 FROM push_address JOIN credential ON credential.id = push_address.credential
            WHERE credential.adult = adult.id)
         ON CONFLICT DO NOTHING",
        json!({"what": serde_json::to_string(&what)?, "about": about}),
    )
}

/// Tells a child on each of their devices. Says whether any of them gets notifications.
pub fn child(change: &Change, child: Uuid, what: ForChild) -> Result<bool, Fault> {
    child_at(change, child, what, change.now.at)
}

/// The same, as news of that time.
pub fn child_at(change: &Change, child: Uuid, what: ForChild, at: Moment) -> Result<bool, Fault> {
    let mut told = false;
    for device in devices::of_child(change, child)? {
        told |= phone(change, device, What::Child(child, what), at)?;
    }
    Ok(told)
}

/// Wakes this child's device, so that it asks what has changed. It shows nothing. `device` is the
/// ID of its credential.
pub fn device(change: &Change, device: Uuid) -> Result<(), Fault> {
    send_later(change, device, None, change.now.at)
}

fn send_later(change: &Change, to: Uuid, what: Option<What>, at: Moment) -> Result<(), Fault> {
    let key = serde_json::to_string(&Message { to, what, at: at.0 })?;
    change.later(Kind::SendPush, &key, at)
}

/// What waits for a parent, and its kind. A TV has none.
type Waiting = [(Uuid, Option<InboxItemKind>)];

/// What a notification says.
struct Words {
    /// The title and the text, if a person sees it.
    shown: Option<[String; 2]>,
    /// What it replaces.
    replaces: String,
    /// What the app knows it by. It reads that under `opencozy`.
    app: Value,
    /// Until when it is worth reading, if that is sooner than for other news.
    until: Option<Moment>,
}

impl Words {
    fn new(title: &str, text: &str, replaces: String, app: Value) -> Self {
        Self {
            shown: Some([title.into(), text.into()]),
            replaces,
            app,
            until: None,
        }
    }

    const fn silent(replaces: String, app: Value) -> Self {
        Self {
            shown: None,
            replaces,
            app,
            until: None,
        }
    }

    fn until(self, until: Moment) -> Self {
        Self {
            until: Some(until),
            ..self
        }
    }
}

/// `None` when it isn't true any more. `when` is for what ends: `Ending::when`.
fn words(
    look: &Look,
    message: &Message,
    when: &str,
    waiting: &Waiting,
) -> Result<Option<Words>, Fault> {
    let notice = |title: &str, text: &str, replaces| {
        Words::new(title, text, replaces, json!({"type": "notice"}))
    };
    Ok(Some(match message.what {
        None => Words::silent("sync".into(), json!({"type": "sync"})),
        Some(What::Child(child, what)) => return childs(look, message, child, what),
        // It may have been tried before, and answered since. Then it must not come back.
        Some(What::Asked(item) | What::AskedQuietly(item)) => {
            let asks = waiting.iter().find(|(id, _)| *id == item);
            return Ok(asks.map(|(_, kind)| asked(item, *kind)));
        }
        Some(What::WatchesOwn(session)) => Words::new(
            "TV time has started",
            "A child is watching with their own time.",
            session.to_string(),
            json!({"type": "notice", "itemId": session}),
        )
        .until(Moment(message.at) + WAKE_S),
        Some(What::Answered(item)) => Words::silent(
            item.to_string(),
            json!({"type": "approval.resolved", "itemId": item}),
        ),
        Some(What::DeviceSilent(device)) => notice(
            "A child’s iPad has gone quiet",
            "It hasn’t been in touch for three days. Check that it is on and online.",
            format!("device/{device}"),
        ),
        Some(What::NotLocked(device)) => notice(
            "A child’s iPad isn’t locked",
            &format!(
                "Its apps are open, also without time. Devices in {APP_NAME} says what to do."
            ),
            format!("lock/{device}"),
        ),
        Some(What::LockedLate(device)) => notice(
            "A child’s iPad locked too late",
            &format!(
                "Its time was over, and its apps may have stayed open. Devices in {APP_NAME} says since when."
            ),
            format!("late/{device}"),
        ),
        Some(What::HouseSilent) => notice(
            &format!("Your home has lost touch with {APP_NAME}"),
            "Paid TV time can’t start until it is back.",
            "house".into(),
        ),
        Some(What::HouseBack) => notice(
            "Your home is back in touch",
            "Paid TV time can start again.",
            "house".into(),
        ),
        Some(What::WallMoved(wall)) => notice(
            "A wall screen is on another network",
            &format!("If you didn’t move it, remove it in {APP_NAME}."),
            format!("wall/{wall}"),
        ),
        Some(What::BackupFailed) => notice(
            "Backups have stopped working",
            &format!("{APP_NAME} still works. The newest backup is more than two days old."),
            "backup".into(),
        ),
        Some(What::ParentAdded(parent)) => notice(
            "A parent was added",
            &format!(
                "Whoever runs {APP_NAME} for you did this. If you don’t know about it, ask them."
            ),
            format!("parent/{parent}"),
        ),
        Some(What::GoogleRefused(account)) => notice(
            "Google wants you to sign in again",
            &format!("Until then its calendars don’t update. Open Calendars in {APP_NAME}."),
            format!("google/{account}"),
        ),
        Some(What::Ends(Thing::SignIn, phone)) => notice(
            "This phone’s sign-in ends soon",
            &format!(
                "It ends {when}, and with it these notifications. Open {APP_NAME}, tap the bell and sign in again."
            ),
            format!("sign-in/{phone}"),
        ),
        Some(What::Ends(Thing::PhonesApp, phone)) => notice(
            &format!("{APP_NAME} on this phone ends soon"),
            &format!("The app stops opening {when}. Install it again before then."),
            format!("app/{phone}"),
        ),
        Some(What::Ends(Thing::ChildsApp, device)) => notice(
            &format!("{APP_NAME} on a child’s iPad ends soon"),
            &format!("The app stops opening {when}. Install it again before then."),
            format!("app/{device}"),
        ),
    }))
}

/// What parents read until their phone has asked for more: only what kind of thing it is.
fn asked(item: Uuid, kind: Option<InboxItemKind>) -> Words {
    let title = match kind {
        Some(InboxItemKind::Completion | InboxItemKind::Routine) => "A chore waits for your OK",
        Some(InboxItemKind::Redemption) => "A reward was bought",
        Some(InboxItemKind::TimeRequest) => "More iPad time?",
        None => "Who’s watching TV?",
    };
    let app = match kind {
        Some(kind) => json!({"type": "approval.pending", "itemId": item, "kind": kind}),
        None => json!({"type": "approval.pending", "itemId": item, "kind": "tv", "version": 1}),
    };
    let text = format!("Open {APP_NAME} to see it.");
    Words::new(title, &text, item.to_string(), app)
}

/// What a child reads. `None` as well when somebody else has this device now.
fn childs(
    look: &Look,
    message: &Message,
    child: Uuid,
    what: ForChild,
) -> Result<Option<Words>, Fault> {
    let theirs: Option<bool> = look.one(
        "SELECT 'true' AS json FROM credential JOIN child ON child.id = children ->> '$[0]'
         WHERE credential.id = ?1->>'device' AND kind = 'device' AND child.id = ?1->>'child' AND archived IS NULL",
        json!({"device": message.to, "child": child}),
    )?;
    if theirs.is_none() {
        return Ok(None);
    }
    let tv =
        |title: &str, text: &str| Words::new(title, text, "tv".into(), json!({"type": "notice"}));
    // The app asks at once what is true now, as after a silent one.
    let time =
        |title: &str, text: &str| Words::new(title, text, "time".into(), json!({"type": "sync"}));
    // The same, and the device locks before it shows this, if what it knows is from before then.
    let over = |text: &str, over: Moment| {
        let app = json!({"type": "sync", "over": over.0});
        Words::new("iPad time is over", text, "time".into(), app)
    };
    let (runs, said) = (screen_time::runs_until(look, child)?, Moment(message.at));
    Ok(match what {
        ForChild::TvEnding(session) => tvs::ends_soon(look, session, child)?.map(|until| {
            tv("5 minutes of TV time left", "The TV goes off after that.").until(until)
        }),
        ForChild::TvAsks(question) => tvs::may_start(look, question, child)?
            .then(|| tv("A TV is on", "Do you want to watch?").until(said + TV_ASKS_S)),
        ForChild::TimeGiven => runs.map(|until| {
            let text = format!("iPad time until {}.", look.now.when(until));
            time("A parent said yes!", &text).until(until)
        }),
        ForChild::TimeRefused => {
            let words = time("Not right now", "A parent said no to more time.");
            Some(words.until(said + WAKE_S))
        }
        ForChild::TimeOver => runs
            .is_none()
            .then(|| over("A parent ended it.", said).until(said + WAKE_S)),
        ForChild::StillOver(since) => (runs.is_none()
            && wakes::open(look, child)?.contains(&message.to))
        .then(|| over("A parent ended it.", Moment(since)).until(said + WAKE_S)),
        ForChild::TimeUp => runs.is_none().then(|| {
            let text = format!("Open {APP_NAME} to see how to get more.");
            over(&text, said).until(said + WAKE_S)
        }),
        ForChild::LaterTimeOver => {
            let text = "A parent canceled the time saved up after this.";
            Some(time("iPad time changed", text).until(said + WAKE_S))
        }
    })
}

/// The job: one notification to one phone or device. After an error it is tried again.
pub async fn send(household: &Household, key: &str) -> Result<(), Fault> {
    let message: Message = serde_json::from_str(key)?;
    if message.ready(household)?.is_none() {
        return Ok(());
    }
    let Some(proof) = proof(household).await? else {
        return Ok(()); // it isn't set up
    };
    // Again, right before it goes out: somebody may have signed out while the proof was made.
    let Some((address, notification)) = message.ready(household)? else {
        return Ok(());
    };
    let place = message.to.to_string();
    let token = household.seal("push")?.open_text(&place, &address.token)?;
    let env = &household.env;
    let sent = apple::send(env, &proof, &token, address.development, &notification);
    // The log gets the line, and never what Apple said.
    match sent.await? {
        Sent::Yes => Ok(()),
        // Unless the app has registered a new one meanwhile.
        Sent::NoSuchAddress => household.change(&household.now()?, |change| {
            change.run(
                "DELETE FROM push_address WHERE hash = ?1->>'hash'",
                json!({"hash": address.hash}),
            )?;
            match message.what {
                Some(what) if what.is_alarm() => hold(change, what),
                Some(What::Ends(thing, id)) => ending::unheard(change, thing, id),
                _ => Ok(()),
            }
        }),
        Sent::NotUs => {
            household.store.run("DELETE FROM push_proof", json!({}))?;
            Err(Fault::broken(Location::caller()))
        }
        Sent::Later => Err(Fault::broken(Location::caller())),
        Sent::Never => {
            Fault::broken(Location::caller());
            Ok(())
        }
    }
}

#[derive(Deserialize)]
struct Address {
    token: String,
    hash: String,
    development: bool,
    /// Until when.
    muted: Option<i64>,
}

impl Message {
    /// Where it goes and what it says now. `None` if it has no use any more, or waits for the end of a mute.
    fn ready(&self, household: &Household) -> Result<Option<(Address, Notification)>, Fault> {
        let now = household.now()?;
        let look = Look::new(&household.store, &now);
        let mut until = self.at + if self.what.is_some() { NEWS_S } else { WAKE_S };
        if now.at.0 >= until {
            return Ok(None);
        }
        let address: Option<Address> = look.one(
            "SELECT json_object('token', token, 'hash', hash,
                'development', json(iif(environment = 'development', 'true', 'false')),
                'muted', iif(push_mute.until > ?1->>'now', push_mute.until, NULL)) AS json
             FROM push_address JOIN credential ON credential.id = push_address.credential
                LEFT JOIN push_mute ON push_mute.adult = credential.adult
             WHERE credential.id = ?1->>'to' AND (credential.until IS NULL OR credential.until > ?1->>'now')",
            json!({"to": self.to, "now": now.at.0}),
        )?;
        let Some(address) = address else {
            return Ok(None);
        };
        let ends = match self.what {
            Some(What::Ends(thing, id)) => match ending::of(&look, thing, id)? {
                None => return Ok(None),
                ends => ends,
            },
            _ => None,
        };
        let about = self.what;
        let of_inbox = matches!(
            about,
            Some(What::Asked(_) | What::AskedQuietly(_) | What::Answered(_))
        );
        let waiting = match of_inbox {
            true => inbox::asked(&look)?,
            false => Vec::new(),
        };
        let when = ends.as_ref().map_or("", |ends| ends.when(now.at));
        let Some(words) = words(&look, self, when, &waiting)? else {
            return Ok(None);
        };
        until = words.until.map_or(until, |sooner| until.min(sooner.0));
        if let Some(what) = about.filter(|_| words.shown.is_some()) {
            if now.at.0 >= until || !what.still_true(&look)? {
                return Ok(None);
            }
            let mut muted = address.muted;
            if let Some(ends) = &ends {
                until = until.min(ends.at);
                // A mute that lasts longer than the thing itself doesn't keep this back on the last day.
                muted = muted
                    .map(|end| if end < ends.at { end } else { ends.last_day() })
                    .filter(|end| *end > now.at.0);
            }
            if let Some(end) = muted {
                if what.is_alarm() || ends.is_some() {
                    household.change(&now, |change| {
                        send_later(change, self.to, self.what, Moment(end))
                    })?;
                }
                return Ok(None);
            }
        }
        let Words {
            shown,
            replaces,
            mut app,
            ..
        } = words;
        let mut aps = serde_json::Map::new();
        if shown.is_none() || app.get("type").is_some_and(|kind| kind == "sync") {
            aps.insert("content-available".into(), 1.into()); // it wakes the app
        }
        if of_inbox {
            must(app.as_object_mut())?.insert("pendingCount".into(), waiting.len().into());
        }
        let locks = app.get("over").is_some();
        let is_shown = shown.is_some();
        if let Some([title, body]) = shown {
            aps.insert("alert".into(), json!({"title": title, "body": body}));
            if about.is_some_and(What::is_quiet) {
                aps.insert("interruption-level".into(), "passive".into());
            } else {
                aps.insert("sound".into(), "default".into());
            }
            if of_inbox {
                aps.insert("badge".into(), waiting.len().into());
                aps.insert("thread-id".into(), "opencozy-approvals".into());
            }
            // The phone puts in the real words, or a child's device locks first.
            if of_inbox || locks || matches!(about, Some(What::WatchesOwn(_))) {
                aps.insert("mutable-content".into(), 1.into());
            }
        }
        let notification = Notification {
            shown: is_shown,
            replaces,
            until,
            payload: json!({"aps": aps, "opencozy": app}),
        };
        Ok(Some((address, notification)))
    }
}

/// The proof from before, while it is good, or a new one.
async fn proof(household: &Household) -> Result<Option<String>, Fault> {
    const PLACE: &str = "proof";
    let seal = household.seal("push")?;
    let kept: Option<String> = household.store.one(
        "SELECT json_quote(proof) AS json FROM push_proof WHERE made > ?1->>'oldest'",
        json!({"oldest": now_ms() - PROOF_MS}),
    )?;
    if let Some(kept) = kept {
        return seal.open_text(PLACE, &kept).map(Some);
    }
    let new = apple::proof(&household.env).await?;
    if let Some(new) = &new {
        household.store.run(
            "INSERT INTO push_proof (one, proof, made) VALUES (1, ?1->>'proof', ?1->>'made')
             ON CONFLICT DO UPDATE SET proof = excluded.proof, made = excluded.made",
            json!({"proof": seal.close_text(PLACE, new)?, "made": now_ms()}),
        )?;
    }
    Ok(new)
}

/// From now on this phone or device gets notifications there. An app that was signed in as another
/// one before gets none for that one any more.
pub fn register(
    change: &Change,
    caller: &Caller,
    body: &PushRegistration,
) -> Result<Answer, Fault> {
    let token = body.token.to_ascii_lowercase();
    let hash = hash(format!("push:{token}"));
    let before: Vec<Uuid> = change.returning(
        "DELETE FROM push_address WHERE hash = ?1->>'hash' RETURNING json_quote(credential) AS json",
        json!({"hash": hash}),
    )?;
    for other in before.into_iter().filter(|before| *before != caller.id) {
        ending::forget(change, other)?;
    }
    let seal = change.seal("push")?;
    change.run(
        "INSERT INTO push_address (credential, token, hash, environment, registered)
         VALUES (?1->>'id', ?1->>'token', ?1->>'hash', ?1->>'environment', ?1->>'now')
         ON CONFLICT (credential) DO UPDATE SET token = excluded.token, hash = excluded.hash,
            environment = excluded.environment, registered = excluded.registered",
        json!({
            "id": caller.id, "token": seal.close_text(&caller.id.to_string(), &token)?, "hash": hash,
            "environment": body.environment, "now": change.now.at.0,
        }),
    )?;
    ending::heard(change, caller, body.app_ends_at)?;
    // What this parent couldn't hear before. Whether it is still true is asked when it goes out.
    let held: Vec<What> = change.returning(
        "DELETE FROM push_held WHERE adult = ?1->>'adult' RETURNING what AS json",
        json!({"adult": caller.adult}),
    )?;
    for what in held {
        send_later(change, caller.id, Some(what), change.now.at)?;
    }
    change.tell(Topic::Credentials, None);
    ok(&json!({"environment": body.environment, "registeredAt": change.time()?}))
}

pub fn unregister(change: &Change, caller: &Caller) -> Result<Answer, Fault> {
    change.run(
        "DELETE FROM push_address WHERE credential = ?1->>'id'",
        json!({"id": caller.id}),
    )?;
    change.tell(Topic::Credentials, None);
    nothing()
}

/// Until when this parent's phones show nothing, if that isn't over.
pub fn muted(look: &Look, caller: &Caller) -> Result<PushMute, Fault> {
    let until: Option<i64> = look.one(
        "SELECT CAST(until AS TEXT) AS json FROM push_mute WHERE adult = ?1->>'adult' AND until > ?1->>'now'",
        json!({"adult": caller.adult, "now": look.now.at.0}),
    )?;
    let time = |until| must(jiff::Timestamp::from_second(until).ok());
    Ok(PushMute {
        muted_until: until.map(time).transpose()?,
    })
}

pub fn mute(change: &Change, caller: &Caller, body: &SetPushMuteBody) -> Result<Answer, Fault> {
    let now = change.now.at.0;
    let until = body.until.map(jiff::Timestamp::as_second);
    if until.is_some_and(|until| until <= now || until > now + LONGEST_MUTE_S) {
        return refuse(400, "invalid_until", "Choose a time in the next 90 days.");
    }
    change.run(
        "INSERT INTO push_mute (adult, until) VALUES (?1->>'adult', ?1->>'until')
         ON CONFLICT DO UPDATE SET until = excluded.until",
        json!({"adult": must(caller.adult)?, "until": until.unwrap_or(0)}),
    )?;
    // Alarms wait for the end of the mute from before. Now they go out, or wait for the new end.
    let waiting: Vec<Message> = change.returning(
        "DELETE FROM job WHERE kind = 'send_push' AND key->>'at' > ?1->>'now'
            AND key->>'to' IN (SELECT id FROM credential WHERE adult = ?1->>'adult')
         RETURNING key AS json",
        json!({"adult": caller.adult, "now": now}),
    )?;
    for message in waiting {
        send_later(change, message.to, message.what, change.now.at)?;
    }
    ok(&muted(change, caller)?)
}
