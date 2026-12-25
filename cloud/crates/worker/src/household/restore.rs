//! Bringing a family back from a backup. It goes into a new object, which takes over only when it has all
//! of it, and from then on the old one refuses everything. The operator asks for this, past the Worker:
//! no request leads here.
use super::{
    AREAS, Household, adults,
    backup::{self, FORMAT, Line, PURPOSE},
    credentials, jobs, people,
    work::Change,
};
use crate::{
    answer::{Answer, nothing, ok},
    directory::{self, Home},
    door,
    fault::{Fault, must, not_found, refuse},
    objects,
    seal::{self, Seal},
    store::Store,
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use uuid::Uuid;

/// How much of a table goes into one statement, by the length of its text. SQL takes 2 MB at a time.
const AT_ONCE: usize = 256 << 10;

#[derive(Serialize, Deserialize)]
pub enum Call {
    /// Writes a backup now: its name.
    BackUp,
    /// Reads this one into this object, which has to be new. It rests until `TakeOver`.
    Restore(String),
    /// This object has the family from now on. Asked again, it goes on where it stopped.
    TakeOver {
        /// Goes on although the object from before doesn't answer, or the Directory knows of none.
        lost: bool,
        /// Parents who come in again although their address leads nowhere any more.
        parents: Vec<Uuid>,
    },
    /// Another object takes this one's place.
    Rest,
    /// Tells the Directory about every door that is open here, for when it has lost some.
    OpenDoors,
}

pub async fn answer(household: &Household, call: Call) -> Answer {
    let done = match call {
        Call::BackUp => backup::write(household).await.and_then(|name| ok(&name)),
        Call::Restore(file) => restore(household, &file).await,
        Call::TakeOver { lost, parents } => take_over(household, lost, &parents).await,
        Call::Rest => rest(household).await,
        Call::OpenDoors => open_doors(household).await,
    };
    done.unwrap_or_else(Answer::from)
}

pub fn resting(store: &Store) -> Result<bool, Fault> {
    must(store.one(
        "SELECT iif(resting, 'true', 'false') AS json FROM backup",
        json!({}),
    )?)
}

/// Before any job runs: is another object this family's home? Then this one was given up as lost, and is back
/// with an old copy of it. It must not back it up, or send anything. When the Directory doesn't answer, it
/// goes on.
pub async fn stopped(household: &Household) -> Result<bool, Fault> {
    if resting(&household.store)? {
        return Ok(true);
    }
    let family = people::id(&household.store)?;
    let (Ok(Some(home)), Some(me)) = (home(household, family).await, household.state.id().name())
    else {
        return Ok(false);
    };
    if home.store == me {
        return Ok(false);
    }
    stop(household).await?;
    Ok(true)
}

async fn home(household: &Household, family: Uuid) -> Result<Option<Home>, Fault> {
    let call = directory::Call::Home(family);
    match objects::directory(&household.env, &call).await? {
        directory::Reply::Home(home) => Ok(Some(home)),
        _ => Ok(None),
    }
}

/// Refuses while another object has this family. Whoever wants to change something asks for the time
/// first, so nothing that was waiting goes on here either.
pub fn awake(store: &Store) -> Result<(), Fault> {
    match resting(store)? {
        true => moved(),
        false => Ok(()),
    }
}

/// Not a 401, which would make the wall and the iPads forget what they have saved.
pub fn moved<T>() -> Result<T, Fault> {
    refuse(503, "moved", "Just a moment. Try again.")
}

async fn restore(household: &Household, name: &str) -> Result<Answer, Fault> {
    let family = name
        .split_once('/')
        .and_then(|(family, _)| family.parse().ok());
    let Some(family) = family else {
        return Err(not_found());
    };
    let file = backup::bucket(&household.env)?.get(name).execute().await?;
    let body = file.as_ref().and_then(worker::Object::body);
    let sealed = body.ok_or_else(not_found)?.bytes().await?;
    let store = &household.store;
    store.together(|| {
        let mut lines = Lines::new(Seal::new(&household.env, family, PURPOSE)?, name, &sealed);
        fill(store, family, &mut lines)?;
        // Not before it is asked to: until then the other one still counts.
        store.run("UPDATE backup SET resting = 1", json!({}))
    })?;
    let rows = backup::parts(store)?
        .into_iter()
        .filter(backup::Part::is_table)
        .map(|part| {
            let count = format!(
                "SELECT CAST(count(*) AS TEXT) AS json FROM {}",
                backup::quoted(&[&part.name])
            );
            let count: Option<u64> = store.one(&count, json!({}))?;
            Ok((part.name, count.into()))
        });
    ok(&json!({"rows": rows.collect::<Result<serde_json::Map<_, _>, Fault>>()?}))
}

/// Puts a backup in place of this object's empty tables, and makes sure that it is all there.
fn fill(store: &Store, family: Uuid, lines: &mut Lines) -> Result<(), Fault> {
    let there: Option<bool> = store.one("SELECT 'true' AS json FROM household", json!({}))?;
    if there.is_some() {
        return refuse(409, "not_empty", "There is a family in this object.");
    }
    let first = must(lines.next()?)?;
    match serde_json::from_str(&first)? {
        Line::Backup {
            format: FORMAT,
            household,
            ..
        } if household == family => {}
        _ => return refuse(422, "backup_format", "This version can't read it."),
    }
    // A row can come before the one it belongs to.
    store.run("PRAGMA defer_foreign_keys = ON", json!({}))?;
    for part in backup::parts(store)?.iter().rev() {
        let gone = format!(
            "DROP {} IF EXISTS {}",
            part.kind,
            backup::quoted(&[&part.name])
        );
        store.run(&gone, json!({}))?;
    }

    let mut read = Sha256::new();
    let mut into = String::new();
    let (mut rows, mut size) = (Vec::new(), 0);
    while let Some(line) = lines.next()? {
        read.update(&line);
        if line.starts_with('[') {
            size += line.len();
            rows.push(serde_json::from_str::<Value>(&line)?);
            if size < AT_ONCE {
                continue;
            }
        }
        if !rows.is_empty() {
            store.run(&into, rows.into())?;
            (rows, size) = (Vec::new(), 0);
        }
        if line.starts_with('[') {
            continue;
        }
        match serde_json::from_str(&line)? {
            Line::Make(sql) => store.run(&sql, json!({}))?,
            Line::Rows { of, columns } => {
                let values: Vec<_> = (0..=columns.len())
                    .map(|at| format!("value->>{at}"))
                    .collect();
                into = format!(
                    "INSERT INTO {} (rowid, {}) SELECT {} FROM json_each(?1)",
                    backup::quoted(&[&of]),
                    backup::quoted(&columns),
                    values.join(", "),
                );
            }
            Line::Backup { .. } => {
                return refuse(422, "backup_format", "This version can't read it.");
            }
        }
    }

    // Read again from the tables it has to be the same, to the letter.
    let mut written = Sha256::new();
    backup::everything(store, &mut |line| {
        written.update(line);
        Ok(())
    })?;
    let odd: Option<bool> = store.one(
        "SELECT 'true' AS json FROM pragma_foreign_key_check",
        json!({}),
    )?;
    if read.finalize() != written.finalize() || odd.is_some() {
        return refuse(422, "backup_incomplete", "Not all of it came back.");
    }
    // An older one gets what its tables have gained since. A newer one isn't ours to change.
    let steps: Vec<(String, usize)> = store.rows(
        "SELECT json_array(area, count(*)) AS json FROM step GROUP BY area",
        json!({}),
    )?;
    let newer = |(area, steps): &(String, usize)| {
        let ours = AREAS.iter().find(|(name, _)| name == area);
        ours.is_none_or(|(_, ours)| ours.len() < *steps)
    };
    if steps.iter().any(newer) {
        return refuse(422, "backup_newer", "A newer version made it.");
    }
    store.migrate(AREAS)
}

/// The lines of a file, opened piece by piece.
struct Lines<'a> {
    seal: Seal,
    name: &'a str,
    pieces: usize,
    sealed: &'a [u8],
    open: Vec<u8>,
    /// How much of `open` has been read.
    from: usize,
}

impl<'a> Lines<'a> {
    const fn new(seal: Seal, name: &'a str, sealed: &'a [u8]) -> Self {
        Self {
            seal,
            name,
            pieces: 0,
            sealed,
            open: Vec::new(),
            from: 0,
        }
    }

    fn next(&mut self) -> Result<Option<String>, Fault> {
        loop {
            let rest = self.open.get(self.from..).unwrap_or_default();
            if let Some(end) = rest.iter().position(|byte| *byte == b'\n') {
                let line = rest.get(..end).unwrap_or_default().to_vec();
                self.from += end + 1;
                return Ok(Some(must(String::from_utf8(line).ok())?));
            }
            if self.sealed.is_empty() && self.pieces > 0 {
                return if rest.is_empty() {
                    Ok(None)
                } else {
                    unreadable()
                };
            }
            self.open.drain(..self.from);
            self.from = 0;
            let piece = self.piece()?;
            self.open.extend(piece);
        }
    }

    fn piece(&mut self) -> Result<Vec<u8>, Fault> {
        let Some((length, rest)) = self.sealed.split_first_chunk() else {
            return unreadable();
        };
        let length = must(usize::try_from(u32::from_be_bytes(*length)).ok())?;
        let Some((sealed, rest)) = rest.split_at_checked(length) else {
            return unreadable();
        };
        let place = seal::piece(self.name, self.pieces, rest.is_empty());
        self.sealed = rest;
        self.pieces += 1;
        self.seal.open(&place, sealed).or_else(|_| unreadable())
    }
}

/// It was sealed with another key or under another name, or somebody changed it.
fn unreadable<T>() -> Result<T, Fault> {
    refuse(422, "backup_unreadable", "This isn't what was written.")
}

/// Each step can be done again, and at no moment do both objects answer.
async fn take_over(household: &Household, lost: bool, parents: &[Uuid]) -> Result<Answer, Fault> {
    let me = must(household.state.id().name())?;
    let family = people::id(&household.store)?;
    let env = &household.env;
    let now = people::now(&household.store, household.at()?)?;
    let before = home(household, family).await?;
    if before.as_ref().is_none_or(|home| home.store != me) {
        let doors = if let Some(before) = before {
            // Once for nothing, while the one from before still answers: it doesn't stop for a refusal.
            let mut trial = None;
            let _: Result<(), Fault> = household.change(&now, |change| {
                trial = Some(still_open(change, &before.doors, parents));
                moved()
            });
            must(trial)??;
            let call = super::Call::Operator(Call::Rest);
            let rests: Result<Answer, Fault> = objects::household(env, &before.store, &call).await;
            if !lost && rests?.status != 204 {
                return refuse(409, "not_resting", "The one from before didn't stop.");
            }
            let open = must(home(household, family).await?)?.doors;
            household.change(&now, |change| still_open(change, &open, parents))?
        } else if lost {
            household.change(&now, open_all)?;
            Vec::new()
        } else {
            return Err(not_found());
        };
        let call = directory::Call::Move {
            household: family,
            store: me,
            doors,
        };
        let _: directory::Reply = objects::directory(env, &call).await?;
    }
    let wake = "UPDATE backup SET resting = 0";
    household.store.run(wake, json!({}))?;
    credentials::send_doors(household).await?;
    jobs::set_alarm(household).await?;
    nothing()
}

async fn rest(household: &Household) -> Result<Answer, Fault> {
    stop(household).await?;
    credentials::send_doors(household).await?;
    nothing()
}

async fn stop(household: &Household) -> Result<(), Fault> {
    let rest = "UPDATE backup SET resting = 1";
    household.store.run(rest, json!({}))?;
    for socket in household.state.get_websockets() {
        let _ = socket.close(Some(1012), Some("moved")); // it comes back, to the new one
    }
    household.storage().delete_alarm().await?;
    Ok(())
}

async fn open_doors(household: &Household) -> Result<Answer, Fault> {
    let now = people::now(&household.store, household.at()?)?;
    household.change(&now, open_all)?;
    credentials::send_doors(household).await?;
    nothing()
}

fn open_all(change: &Change) -> Result<(), Fault> {
    credentials::open_all(change)?;
    for (_, address) in adults::addresses(change)? {
        let door = must(door::of_address(change.env, &address))?;
        credentials::open_door(change, &door, None)?;
    }
    Ok(())
}

/// Whatever was closed since the backup stays closed: a wall screen or a parent who was removed doesn't
/// come back with it. The doors that lead here from now on.
fn still_open(change: &Change, open: &[String], parents: &[Uuid]) -> Result<Vec<String>, Fault> {
    let mut stay = Vec::new();
    for (id, kind, door) in credentials::all(change)? {
        if open.contains(&door) {
            stay.push(door);
        } else {
            credentials::remove(change, &[kind], &id.to_string())?; // and what it opened in a browser
        }
    }
    let mut again = Vec::new();
    for (id, address) in adults::addresses(change)? {
        let door = must(door::of_address(change.env, &address))?;
        if open.contains(&door) {
            stay.push(door);
        } else if parents.contains(&id) {
            again.push(door);
        } else {
            adults::remove(change, id)?;
        }
    }
    if adults::addresses(change)?.is_empty() {
        return refuse(409, "no_parent", "No parent could come in.");
    }
    // A code that waited that night may have been used since. One line per table that has any.
    change.run("DELETE FROM code", json!({}))?;
    change.run("DELETE FROM link", json!({}))?;
    change.run("DELETE FROM pairing", json!({}))?;
    // The Directory counts anew, and what it hadn't heard on that night is long over.
    change.run("DELETE FROM door_change", json!({}))?;
    for door in again {
        credentials::open_door(change, &door, None)?;
    }
    Ok(stay)
}
