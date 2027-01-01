//! Read the key and a single build of the pages at startup. Requests never open files.
use std::collections::{HashMap, HashSet};
use std::fs::{self, File};
use std::io::Read;
use std::net::{Ipv4Addr, SocketAddrV4};
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use hyper::body::Bytes;
use hyper::header::HeaderValue;
use rustix::fs::{Mode, OFlags, open};
use serde::{Deserialize, Serialize};

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Settings {
    pub listen: SocketAddrV4,
    pub house: SocketAddrV4,
    pub go2rtc: SocketAddrV4,
    pub plans: Option<PlansSource>,
    pub cameras: Vec<Camera>,
    #[serde(default)]
    pub groups: Vec<Group>,
    pub pages: PathBuf,
    pub key_file: PathBuf,
    pub catalog_file: PathBuf,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct PlansSource {
    pub port: u16,
    pub owner: String,
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Group {
    pub label: String,
    pub devices: Vec<String>,
}

#[derive(Deserialize, Serialize)]
#[serde(deny_unknown_fields)]
pub struct Camera {
    pub name: String,
    pub label: String,
    pub room: String,
    pub needs_pin: bool,
    // There is no source of motion reports yet.
    #[serde(skip_deserializing)]
    moved_at: Option<String>,
}

pub fn name_ok(name: &str) -> bool {
    (1..=40).contains(&name.len())
        && name
            .bytes()
            .all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == b'-')
}

/// The name of a room or a group. People write them as they like.
pub fn text_ok(text: &str) -> bool {
    text.len() <= 200 && !text.trim().is_empty() && !text.chars().any(char::is_control)
}

impl Settings {
    pub fn load(file: &Path) -> Result<Self, &'static str> {
        let bytes = read(file, 64 * 1024, false).ok_or("Can't read the settings.")?;
        let mut settings: Self =
            serde_json::from_slice(&bytes).map_err(|_| "Check the settings.")?;
        let addresses = [settings.listen, settings.house, settings.go2rtc];
        if let Some(plans) = &settings.plans
            && (plans.port == 0
                || addresses.iter().any(|a| a.port() == plans.port)
                || !name_ok(&plans.owner))
        {
            return Err("Choose a separate plans port and a parent ID.");
        }
        if addresses
            .iter()
            .any(|a| a.ip() != &Ipv4Addr::LOCALHOST || a.port() == 0)
            || HashSet::from(addresses).len() != addresses.len()
        {
            return Err("Choose three different ports on 127.0.0.1.");
        }
        let mut names = HashSet::new();
        if settings.cameras.len() > 32
            || settings.cameras.iter().any(|c| {
                !name_ok(&c.name)
                    || !names.insert(&c.name)
                    || c.label.is_empty()
                    || c.room.is_empty()
            })
        {
            return Err("Check the camera list.");
        }
        if !settings.groups_ok() {
            return Err(
                "Check the groups. Each one has a label of its own and the names of fans and lamps.",
            );
        }
        let base = file.parent().ok_or("Check the settings file.")?;
        settings.pages = base.join(settings.pages);
        settings.key_file = base.join(settings.key_file);
        settings.catalog_file = base.join(settings.catalog_file);
        Ok(settings)
    }

    // The house hasn't said yet what each device is. Its first list does, and
    // then `Agent::apply` checks the rest.
    fn groups_ok(&self) -> bool {
        let labels: HashSet<_> = self.groups.iter().map(|g| &g.label).collect();
        labels.len() == self.groups.len()
            && labels.len() <= 32
            && self.groups.iter().all(|group| {
                let mut names = HashSet::new();
                text_ok(&group.label)
                    && (1..=64).contains(&group.devices.len())
                    && group.devices.iter().all(|name| {
                        name_ok(name)
                            && names.insert(name)
                            && !labels.contains(name)
                            && !self.cameras.iter().any(|c| c.name == *name)
                    })
            })
    }
}

/// A file as it is, never behind a link. A private one is only for this account.
pub fn read(path: &Path, max: u64, private: bool) -> Option<Vec<u8>> {
    let flags = OFlags::RDONLY | OFlags::CLOEXEC | OFlags::NOFOLLOW | OFlags::NONBLOCK;
    let file = File::from(open(path, flags, Mode::empty()).ok()?);
    let meta = file.metadata().ok()?;
    if !meta.is_file()
        || meta.len() > max
        || (private
            && (meta.uid() != rustix::process::geteuid().as_raw() || meta.mode() & 0o077 != 0))
    {
        return None;
    }
    let mut bytes = Vec::new();
    file.take(max + 1).read_to_end(&mut bytes).ok()?;
    (bytes.len() as u64 <= max).then_some(bytes)
}

pub struct Key(HeaderValue);

impl Key {
    pub fn load(file: &Path) -> Option<Self> {
        let bytes = read(file, 512, true)?;
        Self::parse(std::str::from_utf8(&bytes).ok()?)
    }

    pub fn parse(text: &str) -> Option<Self> {
        let key = text.trim_end_matches(['\r', '\n']);
        if key.is_empty() || !key.bytes().all(|b| b.is_ascii_graphic()) {
            return None;
        }
        let mut header = HeaderValue::from_str(&format!("Bearer {key}")).ok()?;
        header.set_sensitive(true);
        Some(Self(header))
    }

    pub fn bearer(&self) -> HeaderValue {
        self.0.clone()
    }

    pub fn appears_in(&self, bytes: &[u8]) -> bool {
        let Some(secret) = self.0.as_bytes().strip_prefix(b"Bearer ") else {
            return true;
        };
        bytes.windows(secret.len()).any(|w| w == secret)
    }
}

pub type Pages = HashMap<String, (&'static str, Bytes)>;

pub fn pages(folder: &Path, key: &Key) -> Result<Pages, String> {
    const BAD_PAGES: &str = "Check the folder of pages.";
    let mut pages = Pages::new();
    let mut remaining = 64 * 1024 * 1024;
    for dir in ["", "assets"] {
        let path = folder.join(dir);
        if dir == "assets" && !path.exists() {
            continue;
        }
        if !path.symlink_metadata().map_err(|_| BAD_PAGES)?.is_dir() {
            return Err(BAD_PAGES.into());
        }
        for entry in fs::read_dir(path).map_err(|_| BAD_PAGES)? {
            let entry = entry.map_err(|_| BAD_PAGES)?;
            let name = entry.file_name().into_string().map_err(|_| BAD_PAGES)?;
            if key.appears_in(name.as_bytes()) {
                return Err(BAD_PAGES.into());
            }
            if name.starts_with('.') || !entry.file_type().map_err(|_| BAD_PAGES)?.is_file() {
                if dir == "assets" {
                    return Err(format!(
                        "Unsupported entry in assets/{}.",
                        name.escape_default()
                    ));
                }
                continue;
            }
            let mime = match entry.path().extension().and_then(|s| s.to_str()) {
                Some("html") => "text/html; charset=utf-8",
                Some("js" | "mjs") => "text/javascript",
                Some("css") => "text/css",
                Some("svg") => "image/svg+xml",
                Some("png") => "image/png",
                Some("jpg" | "jpeg") => "image/jpeg",
                Some("webp") => "image/webp",
                Some("ico") => "image/x-icon",
                Some("woff2") => "font/woff2",
                Some("ttf") => "font/ttf",
                Some("txt") => "text/plain; charset=utf-8",
                Some("webmanifest") => "application/manifest+json",
                Some("wasm") => "application/wasm",
                _ if dir == "assets" => {
                    return Err(format!(
                        "Unknown file type in assets/{}.",
                        name.escape_default()
                    ));
                }
                _ => continue,
            };
            let bytes =
                read(&entry.path(), remaining.min(16 * 1024 * 1024), false).ok_or(BAD_PAGES)?;
            if pages.len() >= 1024 || key.appears_in(&bytes) {
                return Err(BAD_PAGES.into());
            }
            remaining -= bytes.len() as u64;
            let url = if dir.is_empty() {
                format!("/{name}")
            } else {
                format!("/{dir}/{name}")
            };
            pages.insert(url, (mime, Bytes::from(bytes)));
        }
    }
    let index = pages.get("/index.html").ok_or(BAD_PAGES)?.clone();
    pages.insert("/".into(), index.clone());
    pages.insert("/display".into(), index);
    Ok(pages)
}
