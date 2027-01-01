//! The settings, and the two secrets, which are in files of their own.
use std::collections::HashSet;
use std::fs::File;
use std::io::Read;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use base64::Engine;
use base64::prelude::BASE64_STANDARD;
use jiff::tz::TimeZone;
use rustix::fs::{Mode, OFlags, open};
use serde::{Deserialize, Serialize};
use ureq::http::HeaderValue;

use crate::web::Address;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Written {
    server: String,
    apple_id: String,
    password_file: PathBuf,
    key_file: PathBuf,
    time_zone: String,
    #[serde(default)]
    calendars: Vec<Pair>,
}

/// A calendar at Apple, and the key under which a parent added it.
#[derive(Clone, Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Pair {
    pub calendar: String,
    pub key: String,
}

pub struct Settings {
    pub server: Address,
    pub zone: TimeZone,
    pub calendars: Vec<Pair>,
    apple_id: String,
    password_file: PathBuf,
    key_file: PathBuf,
}

impl Settings {
    pub fn load(file: &Path) -> Result<Self, &'static str> {
        let bytes = read(file, 64 * 1024, false).ok_or("Can't read the settings.")?;
        let written: Written = serde_json::from_slice(&bytes)
            .map_err(|_| "Check the settings. example.json shows what belongs there.")?;
        let server = Address::read(&written.server)
            .filter(Address::is_only_a_host)
            .ok_or("The server's address has to look like https://opencozy.example.test")?;
        let zone = TimeZone::get(&written.time_zone)
            .map_err(|_| "Check the time zone. It has to look like America/New_York.")?;
        let id = &written.apple_id;
        if !id.contains('@') || id.contains(':') || !id.bytes().all(|c| c.is_ascii_graphic()) {
            return Err("The Apple ID has to be an email address.");
        }
        let mut keys = HashSet::new();
        let mut calendars = written.calendars.iter();
        if calendars.len() > 50 || !calendars.all(|one| key_ok(&one.key) && keys.insert(&one.key)) {
            return Err(
                "Each calendar needs a key of its own, of small letters, digits, dots, dashes and underscores.",
            );
        }
        let base = file.parent().ok_or("Check the settings file.")?;
        Ok(Self {
            server,
            zone,
            password_file: base.join(written.password_file),
            key_file: base.join(written.key_file),
            calendars: written.calendars,
            apple_id: written.apple_id,
        })
    }

    /// What signs a request to Apple.
    pub fn apple(&self) -> Result<HeaderValue, &'static str> {
        let password = secret(&self.password_file)
            .ok_or("The file with Apple's password has to be yours, with mode 0600.")?;
        // So that nobody puts the password of the whole account here, or wastes a try on a typing error.
        let parts: Vec<_> = password.split('-').collect();
        let part = |one: &&str| one.len() == 4 && one.bytes().all(|c| c.is_ascii_lowercase());
        if parts.len() != 4 || !parts.iter().all(part) {
            return Err(
                "Use an app-specific password from Apple. It looks like xxxx-xxxx-xxxx-xxxx.",
            );
        }
        let both = BASE64_STANDARD.encode(format!("{}:{password}", self.apple_id));
        header(&format!("Basic {both}"))
    }

    /// What signs a request to our server.
    pub fn server(&self) -> Result<HeaderValue, &'static str> {
        let key = secret(&self.key_file)
            .ok_or("The file with the server's key has to be yours, with mode 0600.")?;
        header(&format!("Bearer {key}"))
    }
}

fn header(text: &str) -> Result<HeaderValue, &'static str> {
    let mut header =
        HeaderValue::from_str(text).map_err(|_| "Check the files with the secrets.")?;
    header.set_sensitive(true);
    Ok(header)
}

fn key_ok(key: &str) -> bool {
    let letter = |c: u8| c.is_ascii_lowercase() || c.is_ascii_digit();
    (1..=64).contains(&key.len())
        && key.bytes().next().is_some_and(letter)
        && key.bytes().all(|c| letter(c) || b"_.-".contains(&c))
}

fn secret(file: &Path) -> Option<String> {
    let text = String::from_utf8(read(file, 512, true)?).ok()?;
    let text = text.trim_end_matches(['\r', '\n']);
    let fine = !text.is_empty() && text.bytes().all(|c| c.is_ascii_graphic());
    fine.then(|| text.to_owned())
}

/// A file as it is, never behind a link. A private one is only for this account. As in `house-agent`.
fn read(path: &Path, max: u64, private: bool) -> Option<Vec<u8>> {
    let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK;
    let file = File::from(open(path, flags, Mode::empty()).ok()?);
    let meta = file.metadata().ok()?;
    let ours = meta.uid() == rustix::process::geteuid().as_raw() && meta.mode() & 0o077 == 0;
    if !meta.is_file() || (private && !ours) {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(max + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= max).then_some(bytes)
}
