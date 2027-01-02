use std::collections::BTreeMap;
use std::fs::File;
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use hyper::header::HeaderValue;
use jiff::civil::{Date, Weekday};
use jiff::tz::TimeZone;
use jiff::{Timestamp, ToSpan};
use rustix::fs::{Mode, OFlags, open};
use serde::Deserialize;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    pub port: u16,
    token_file: PathBuf,
    pub time_zone: String,
    pub parent_project: String,
    pub goals: BTreeMap<String, f64>,
    pub start: String,
}

impl Settings {
    pub fn load(file: &Path) -> Result<(Self, HeaderValue), &'static str> {
        const CHECK: &str = "Check the plans settings.";
        let bytes = read(file, 64 * 1024, false).ok_or(CHECK)?;
        let settings: Self = serde_json::from_slice(&bytes).map_err(|_| CHECK)?;
        let name_ok = |s: &str| !s.trim().is_empty() && s.len() <= 512;
        if settings.port == 0
            || !name_ok(&settings.parent_project)
            || !(1..=64).contains(&settings.goals.len())
            || settings
                .goals
                .iter()
                .any(|(name, hours)| !name_ok(name) || *hours <= 0.0)
            || settings.period(Timestamp::now()).is_none()
        {
            return Err(CHECK);
        }
        let path = file.parent().ok_or(CHECK)?.join(&settings.token_file);
        let token = bearer(&path).ok_or("Use your own Todoist token file with mode 0600.")?;
        Ok((settings, token))
    }

    pub fn period(&self, now: Timestamp) -> Option<(TimeZone, Date, Timestamp)> {
        let zone = TimeZone::get(&self.time_zone).ok()?;
        let today = zone.to_datetime(now).date();
        let first = if self.start == "week" {
            today
                .checked_sub(i64::from(today.weekday().since(Weekday::Monday)).days())
                .ok()?
        } else {
            self.start
                .parse::<Date>()
                .ok()
                .filter(|d| d.to_string() == self.start && *d <= today)?
        };
        let since = zone.to_timestamp(first.at(0, 0, 0, 0)).ok()?;
        Some((zone, today, since))
    }
}

fn read(path: &Path, max: u64, private: bool) -> Option<Vec<u8>> {
    let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK;
    let file = File::from(open(path, flags, Mode::empty()).ok()?);
    let meta = file.metadata().ok()?;
    if !meta.is_file()
        || meta.len() > max
        || (private
            && (meta.uid() != rustix::process::geteuid().as_raw() || meta.mode() & 0o7777 != 0o600))
    {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(max + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= max).then_some(bytes)
}

fn bearer(path: &Path) -> Option<HeaderValue> {
    let bytes = read(path, 512, true)?;
    let token = std::str::from_utf8(&bytes)
        .ok()?
        .trim_end_matches(['\r', '\n']);
    if token.is_empty() || !token.bytes().all(|b| b.is_ascii_graphic()) {
        return None;
    }
    let mut header = HeaderValue::from_str(&format!("Bearer {token}")).ok()?;
    header.set_sensitive(true);
    Some(header)
}
