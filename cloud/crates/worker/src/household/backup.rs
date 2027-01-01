//! Backups: everything in this family's database, sealed, as one file in R2 each night.
//!
//! It is read table by table from the database itself, so a new table is in it without anybody thinking
//! of it. The rows of a few are left out on purpose (`is_kept`). The file is lines of JSON: what it is, the
//! tables, their rows as lists, the indexes and triggers. It is sealed in pieces, and each opens only at its
//! place in the file of this name. `restore.rs` reads it back.
use super::{
    Household, claude, house_copy,
    jobs::Kind,
    people,
    push::{self, What},
    restore,
};
use crate::{
    fault::{Fault, must},
    seal::{self, Seal},
    store::Store,
};
use rules::{
    Moment, Now,
    day::{self, TimeOfDay},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use std::{mem, panic::Location};
use uuid::Uuid;
use worker::{Bucket, Env, ResponseBody};

pub const STEPS: &[&str] = &["
    CREATE TABLE backup (
        one INTEGER PRIMARY KEY CHECK (one = 1), -- there is one row
        failing INTEGER, -- since when it hasn't worked
        told INTEGER NOT NULL DEFAULT 0 CHECK (told IN (0, 1)), -- whether the parents have heard of that
        -- Another object has this family now, or will hand it over: this one refuses everything.
        resting INTEGER NOT NULL DEFAULT 0 CHECK (resting IN (0, 1))
    ) STRICT;
    INSERT INTO backup (one) VALUES (1);
", "
    -- The backup that this object was filled from.
    ALTER TABLE backup ADD COLUMN source TEXT;
", "
    -- Not when one failed: a crash can't note that. When the last one worked, or this object got the family.
    ALTER TABLE backup DROP COLUMN failing;
    ALTER TABLE backup ADD COLUMN worked INTEGER NOT NULL DEFAULT 0;
    UPDATE backup SET worked = unixepoch();
", "
    -- New each time that it starts to rest: whoever erases it has to have seen what it held in this one.
    ALTER TABLE backup ADD COLUMN rest TEXT;
"];

/// What seals a backup, and nothing else.
pub const PURPOSE: &str = "backup";
/// Another way to write the file gets the next number.
pub const FORMAT: u32 = 1;
/// Everybody is asleep, and no clock change skips it in most places.
const AT: &str = "03:00";
const KEEP_S: i64 = 30 * 24 * 60 * 60;
/// The job tries again by itself. After two nights without one it is time to tell somebody, at 9 AM.
const PATIENCE_S: i64 = (2 * 24 + 6) * 60 * 60;
/// What parents asked the AI service is gone after a day, and a backup would keep it for a month.
const QUESTIONS: &str = "help_question";
/// How much is sealed at a time, and how many rows are read at a time.
const PIECE: usize = 1 << 20;
const ROWS: usize = 500;

/// A line of the file that isn't a row.
#[derive(Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Line {
    Backup {
        format: u32,
        household: Uuid,
        at: String,
    },
    /// The SQL that makes a table, an index or a trigger. All tables come first, because their rows
    /// belong to each other. Triggers come last: they have counted those rows before.
    Make(String),
    /// The rows of this table come next: lists of `rowid` and these columns.
    Rows { of: String, columns: Vec<String> },
}

#[expect(clippy::disallowed_methods, reason = "the one way to the backups")]
pub fn bucket(env: &Env) -> worker::Result<Bucket> {
    env.bucket("BACKUPS")
}

/// Tonight's, and when the next one is due. An old copy must not become the newest backup, so it waits until
/// the Directory says that the family is here.
pub async fn nightly(household: &Household) -> Result<(), Fault> {
    if !restore::at_home(household).await? {
        return restore::moved();
    }
    write(household).await?;
    household.change(&household.now()?, |change| {
        change.later(Kind::Backup, "", next(change.now)?)
    })
}

/// Tells the parents, once, when none has worked for too long. Every alarm asks this before its jobs, so it
/// doesn't matter how the backup ends.
pub fn overdue(household: &Household) -> Result<(), Fault> {
    household.change(&household.now()?, |change| {
        let late: Vec<bool> = change.returning(
            "UPDATE backup SET told = 1 WHERE told = 0 AND worked <= ?1->>'since' RETURNING 'true' AS json",
            json!({"since": change.now.at.0 - PATIENCE_S}),
        )?;
        match late.is_empty() {
            true => Ok(()),
            false => push::parents(change, What::BackupFailed),
        }
    })
}

fn next(now: &Now) -> Result<Moment, Fault> {
    let time = must(TimeOfDay::parse(AT))?;
    let on = |days| day::at(day::add_days(now.today(), days), time, &now.zone);
    Ok(Some(on(0)).filter(|at| *at > now.at).unwrap_or(on(1)))
}

/// Writes one now, and throws away those that are too old. Its name.
pub async fn write(household: &Household) -> Result<String, Fault> {
    let now = household.now()?.at;
    #[cfg(feature = "local")]
    super::local::may_crash(&household.store)?;
    let family = people::id(&household.store)?;
    let name = |at: Moment| Ok::<_, Fault>(format!("{family}/{}", time(at)?));
    let new = name(now)?;
    let mut file = File::new(household.seal(PURPOSE)?, &new);
    let start = Line::Backup {
        format: FORMAT,
        household: family,
        at: time(now)?,
    };
    file.line(&serde_json::to_string(&start)?)?;
    // From the first row to the last nothing waits, so it is all from the same moment.
    everything(&household.store, &mut |line| file.line(line))?;
    let bucket = bucket(&household.env)?;
    // Where the family is, for when the Directory is lost.
    let object = household.state.id().name().unwrap_or_default();
    bucket
        .put(&new, file.end()?)
        .custom_metadata([("object".to_owned(), object)])
        .execute()
        .await?;
    household.store.run(
        "UPDATE backup SET worked = ?1->>'now', told = 0",
        json!({"now": now.0}),
    )?;
    // Only now, with a new one there. If this fails, it is tomorrow's to do.
    let _ = throw_away(&bucket, &format!("{family}/"), &name(now + -KEEP_S)?).await;
    Ok(new)
}

/// The name of the newest one, for the house (`house_copy.rs`).
pub async fn newest(household: &Household) -> Result<Option<String>, Fault> {
    let family = format!("{}/", people::id(&household.store)?);
    let files = bucket(&household.env)?
        .list()
        .prefix(family)
        .execute()
        .await?
        .objects();
    Ok(files.iter().map(worker::Object::key).max())
}

/// This one as it lies there, for the Worker to send on: it never has all of it in memory.
pub async fn open(env: &Env, name: &str) -> Result<ResponseBody, Fault> {
    let file = bucket(env)?.get(name).execute().await?;
    let body = file.as_ref().and_then(worker::Object::body);
    Ok(body.ok_or_else(house_copy::none_yet)?.response_body()?)
}

/// The names sort by time.
async fn throw_away(bucket: &Bucket, family: &str, before: &str) -> Result<(), Fault> {
    let files = bucket.list().prefix(family).execute().await?.objects();
    let names = files.iter().map(worker::Object::key);
    let old: Vec<_> = names.filter(|name| name.as_str() < before).collect();
    if !old.is_empty() {
        bucket.delete_multiple(old).await?;
    }
    Ok(())
}

fn time(at: Moment) -> Result<String, Fault> {
    let at = must(jiff::Timestamp::from_second(at.0).ok())?;
    Ok(at.to_string())
}

/// The file while it is written.
struct File<'a> {
    seal: Seal,
    name: &'a str,
    pieces: usize,
    done: Vec<u8>,
    open: Vec<u8>,
}

impl<'a> File<'a> {
    const fn new(seal: Seal, name: &'a str) -> Self {
        Self {
            seal,
            name,
            pieces: 0,
            done: Vec::new(),
            open: Vec::new(),
        }
    }

    fn line(&mut self, line: &str) -> Result<(), Fault> {
        self.open.extend(line.as_bytes());
        self.open.push(b'\n');
        while self.open.len() > PIECE {
            let rest = self.open.split_off(PIECE);
            self.close(false)?;
            self.open = rest;
        }
        Ok(())
    }

    /// The length of each piece stands before it.
    fn close(&mut self, last: bool) -> Result<(), Fault> {
        let place = seal::piece(self.name, self.pieces, last);
        let sealed = self.seal.close(&place, &mem::take(&mut self.open))?;
        let length = must(u32::try_from(sealed.len()).ok())?;
        self.done.extend(length.to_be_bytes());
        self.done.extend(sealed);
        self.pieces += 1;
        Ok(())
    }

    fn end(mut self) -> Result<Vec<u8>, Fault> {
        self.close(true)?;
        Ok(self.done)
    }
}

/// A table, an index or a trigger, as the database describes it.
#[derive(Deserialize)]
pub struct Part {
    pub kind: String,
    pub name: String,
    pub sql: String,
    columns: Vec<String>,
    /// Whether JSON has all of its values exactly.
    exact: bool,
}

impl Part {
    pub fn is_table(&self) -> bool {
        self.kind == "table"
    }
}

/// All of them but SQLite's and Cloudflare's own, tables first. Numbers that `AUTOINCREMENT` counts
/// start again, and so does the Directory's count of them.
pub fn parts(store: &Store) -> Result<Vec<Part>, Fault> {
    store.rows(
        "SELECT json_object('kind', type, 'name', name, 'sql', sql,
            'columns', (SELECT json_group_array(name) FROM pragma_table_info(part.name)),
            'exact', json(iif(EXISTS (SELECT 1 FROM pragma_table_info(part.name) WHERE type NOT IN ('TEXT', 'INTEGER')), 'false', 'true'))) AS json
         FROM sqlite_schema AS part
         WHERE sql IS NOT NULL AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' AND name NOT LIKE '\\_%' ESCAPE '\\'
         ORDER BY type <> 'table', rowid",
        json!({}),
    )
}

/// Every line of a backup but the first.
pub fn everything(
    store: &Store,
    line: &mut dyn FnMut(&str) -> Result<(), Fault>,
) -> Result<(), Fault> {
    let (tables, others): (Vec<_>, Vec<_>) = parts(store)?.into_iter().partition(Part::is_table);
    let make = |parts: &[Part], line: &mut dyn FnMut(&str) -> Result<(), Fault>| {
        let mut all = parts.iter().map(|part| Line::Make(part.sql.clone()));
        all.try_for_each(|make| line(&serde_json::to_string(&make)?))
    };
    make(&tables, line)?;
    for Part {
        name,
        columns,
        exact,
        ..
    } in tables
    {
        if !exact {
            return Err(Fault::broken(Location::caller()));
        }
        if !is_kept(&name) {
            continue;
        }
        let select = format!(
            "SELECT json_array(rowid, {}) AS json FROM {} WHERE rowid > ?1->>'after' ORDER BY rowid LIMIT {ROWS}",
            quoted(&columns),
            quoted(&[&name]),
        );
        line(&serde_json::to_string(&Line::Rows { of: name, columns })?)?;
        let mut after = i64::MIN;
        loop {
            let rows = store.texts(&select, json!({"after": after}))?;
            for row in &rows {
                line(row)?;
            }
            let Some(last) = rows.last().filter(|_| rows.len() == ROWS) else {
                break;
            };
            let last: Vec<Value> = serde_json::from_str(last)?;
            after = must(last.first().and_then(Value::as_i64))?;
        }
    }
    make(&others, line)
}

/// Whether the rows of a table go into a backup. An empty table does in any case.
fn is_kept(table: &str) -> bool {
    table != QUESTIONS && !claude::NOT_KEPT.contains(&table)
}

/// Names from the database's own description, for SQL.
pub fn quoted(names: &[impl AsRef<str>]) -> String {
    let quoted = |name: &str| format!("\"{}\"", name.replace('"', "\"\""));
    let names: Vec<_> = names.iter().map(|name| quoted(name.as_ref())).collect();
    names.join(", ")
}
