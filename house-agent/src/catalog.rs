//! What the ID of a card stands for. Only this file at home knows it. An ID
//! belongs to one thing for good, also once that thing has gone away.
use std::collections::{HashMap, HashSet};
use std::ffi::OsString;
use std::fs::{self, File};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};

use rustix::fs::{Mode, OFlags, open};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};

use crate::changes::Device;
use crate::settings::{Camera, Group, name_ok, read, text_ok};

// Everything that ever was, so far more than the 256 devices and 32 cameras
// that can be there at once. So many of the longest names fit in the file.
const MAX_THINGS: usize = 4096;
const MAX_BYTES: u64 = 2 * 1024 * 1024;

// A device's kind belongs to it. A lamp's old card never becomes a door's.
#[derive(Clone, PartialEq, Deserialize, Serialize)]
#[serde(tag = "is", rename_all = "lowercase")]
enum What {
    Device { kind: String, name: String },
    Room { name: String },
    Camera { name: String },
    Cameras,
    Group { name: String },
}

impl What {
    fn ok(&self) -> bool {
        match self {
            Self::Device { kind, name } => name_ok(kind) && name_ok(name),
            Self::Camera { name } => name_ok(name),
            Self::Room { name } | Self::Group { name } => text_ok(name),
            Self::Cameras => true,
        }
    }

    fn called(&self) -> (&str, &str) {
        match self {
            Self::Device { name, .. } => ("device", name),
            Self::Room { name } => ("room", name),
            Self::Camera { name } => ("camera", name),
            Self::Cameras => ("cameras", ""),
            Self::Group { name } => ("group", name),
        }
    }
}

#[derive(Clone, Deserialize, Serialize)]
struct Thing {
    id: String,
    #[serde(flatten)]
    what: What,
}

pub struct Catalog {
    file: PathBuf,
    things: Vec<Thing>,
    // Held as long as the program runs, so nobody else writes meanwhile.
    _only: File,
}

impl Catalog {
    /// Never starts over by itself: with new IDs every card loses its meaning.
    pub fn load(file: &Path) -> Result<Self, &'static str> {
        let only = hold(file)?;
        if file.symlink_metadata().is_err() {
            return Err(
                "There is no catalog. Restore it from a copy, or every card has to be placed again. \
                 Only a new house gets its first one with: house-agent new-catalog SETTINGS",
            );
        }
        let things = read(file, MAX_BYTES, true)
            .and_then(|bytes| parse(&bytes))
            .ok_or("The catalog is damaged, or not for you alone. Restore it from a copy.")?;
        Ok(Self {
            file: file.into(),
            things,
            _only: only,
        })
    }

    pub fn first(file: &Path) -> Result<Self, &'static str> {
        let only = hold(file)?;
        if file.symlink_metadata().is_ok() {
            return Err("There is a catalog already. Nothing was changed.");
        }
        let catalog = Self {
            file: file.into(),
            things: Vec::new(),
            _only: only,
        };
        catalog.save(&[]).ok_or("Can't save the catalog.")?;
        Ok(catalog)
    }

    /// The same thing under a new name. What it is stays as it was.
    pub fn rename(&mut self, is: &str, old: &str, new: &str) -> Result<(), &'static str> {
        let named = |name| {
            let things = self.things.iter().map(|t| t.what.called());
            things.filter(|called| *called == (is, name)).count()
        };
        if named(new) > 0 {
            return Err("The new name is in the catalog already. Nothing was changed.");
        }
        match named(old) {
            0 => return Err("The old name isn't in the catalog."),
            1 => {}
            _ => {
                return Err(
                    "Things of two kinds had the old name, so nobody can tell which one \
                     this is. Nothing was changed.",
                );
            }
        }
        let mut next = self.things.clone();
        for thing in &mut next {
            if thing.what.called() == (is, old)
                && let What::Device { name, .. }
                | What::Room { name }
                | What::Camera { name }
                | What::Group { name } = &mut thing.what
            {
                *name = new.into();
            }
        }
        if !next.iter().all(|t| t.what.ok()) {
            return Err("The new name isn't one that the house can have.");
        }
        self.save(&next).ok_or("Can't save the catalog.")?;
        self.things = next;
        Ok(())
    }

    /// The list for the screens, and whether everything has its place in it.
    /// Nobody hears an ID before it is on the disk.
    pub fn list(
        &mut self,
        devices: &[Device],
        cameras: &[Camera],
        groups: &[Group],
    ) -> (Vec<Value>, bool) {
        let wanted = wanted(devices, cameras, groups);
        let mut ids = self.ids();
        let new: Vec<_> = wanted.iter().filter(|w| !self.has(&w.0)).collect();
        if !new.is_empty() {
            let mut next = self.things.clone();
            for (what, _) in new {
                if next.len() < MAX_THINGS
                    && let Some(id) = new_id(&mut ids)
                {
                    let what = what.clone();
                    next.push(Thing { id, what });
                }
            }
            if self.save(&next).is_some() {
                self.things = next;
            }
        }
        let list: Vec<_> = wanted
            .iter()
            .filter_map(|(what, members)| {
                let id = &self.things.iter().find(|t| t.what == *what)?.id;
                Some(match what {
                    What::Device { name, .. } => json!({"id":id,"is":"device","name":name}),
                    What::Room { name } => json!({"id":id,"is":"room","name":name}),
                    What::Camera { name } => json!({"id":id,"is":"camera","name":name}),
                    What::Cameras => json!({"id":id,"is":"cameras"}),
                    What::Group { name } => {
                        json!({"id":id,"is":"group","label":name,"devices":members})
                    }
                })
            })
            .collect();
        let complete = list.len() == wanted.len();
        (list, complete)
    }

    /// Whether a group ever had its place in the list, so that it has worked.
    pub fn knows_group(&self, label: &str) -> bool {
        self.things
            .iter()
            .any(|t| t.what.called() == ("group", label))
    }

    fn has(&self, what: &What) -> bool {
        self.things.iter().any(|t| t.what == *what)
    }

    fn ids(&self) -> HashSet<String> {
        self.things.iter().map(|t| t.id.clone()).collect()
    }

    // Whole or not at all, also when the power goes in the middle.
    fn save(&self, things: &[Thing]) -> Option<()> {
        let lines: Result<Vec<_>, _> = things.iter().map(serde_json::to_string).collect();
        let text = format!("[\n{}\n]\n", lines.ok()?.join(",\n"));
        let new = beside(&self.file, ".new");
        let _ = fs::remove_file(&new);
        let flags = OFlags::WRONLY | OFlags::CREATE | OFlags::EXCL;
        let mut file = private(&new, flags)?;
        file.write_all(text.as_bytes()).ok()?;
        file.sync_all().ok()?;
        fs::rename(&new, &self.file).ok()?;
        if let Some(folder) = self.file.parent().and_then(|f| File::open(f).ok()) {
            let _ = folder.sync_all();
        }
        Some(())
    }
}

fn beside(file: &Path, end: &str) -> OsString {
    let mut name = file.as_os_str().to_owned();
    name.push(end);
    name
}

fn private(file: &OsString, flags: OFlags) -> Option<File> {
    let flags = flags | OFlags::CLOEXEC | OFlags::NOFOLLOW;
    Some(File::from(open(file, flags, Mode::RUSR | Mode::WUSR).ok()?))
}

fn hold(file: &Path) -> Result<File, &'static str> {
    let lock = private(&beside(file, ".lock"), OFlags::RDWR | OFlags::CREATE)
        .ok_or("Can't write in the folder of the catalog.")?;
    lock.try_lock()
        .map_err(|_| "Stop the house agent first. It is using the catalog.")?;
    Ok(lock)
}

fn parse(bytes: &[u8]) -> Option<Vec<Thing>> {
    let original: Value = serde_json::from_slice(bytes).ok()?;
    let things: Vec<Thing> = serde_json::from_slice(bytes).ok()?;
    let mut ids = HashSet::new();
    let sound = things.len() <= MAX_THINGS
        // Anything left over means that the file isn't what we wrote.
        && serde_json::to_value(&things).ok()? == original
        && things.iter().all(|t| {
            t.id.len() == 12
                && t.id.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit())
                && t.what.ok()
                && ids.insert(&t.id)
        })
        && things
            .iter()
            .enumerate()
            .all(|(i, t)| !things.iter().skip(i + 1).any(|other| other.what == t.what));
    sound.then_some(things)
}

// Never made from a name, because names can be guessed.
fn new_id(ids: &mut HashSet<String>) -> Option<String> {
    let mut random = File::open("/dev/urandom").ok()?;
    loop {
        let mut id = String::new();
        while id.len() < 12 {
            let mut byte = [0];
            random.read_exact(&mut byte).ok()?;
            let [byte] = byte;
            // 252 is 7 times 36. With the rest, a to d would come more often.
            if byte < 252 {
                let letter = b"abcdefghijklmnopqrstuvwxyz0123456789".get(usize::from(byte % 36))?;
                id.push(char::from(*letter));
            }
        }
        if ids.insert(id.clone()) {
            return Some(id);
        }
    }
}

// A lock without a sensor of its own is a door seen only in half. Neither it
// nor a sensor that it shares gets a card.
fn halves(devices: &[Device]) -> HashSet<&str> {
    let mut locks = HashMap::new();
    for lock in devices.iter().filter(|d| d.kind == "lock") {
        locks
            .entry(lock.door.as_deref())
            .or_insert_with(Vec::new)
            .push(lock.name.as_str());
    }
    let mut halves = HashSet::new();
    for (door, names) in locks {
        let sensor = door.filter(|s| devices.iter().any(|d| d.kind == "door" && d.name == *s));
        if sensor.is_none() || names.len() > 1 {
            halves.extend(names);
            halves.extend(sensor);
        }
    }
    halves
}

fn wanted(
    devices: &[Device],
    cameras: &[Camera],
    groups: &[Group],
) -> Vec<(What, Option<Vec<String>>)> {
    let halves = halves(devices);
    let mut wanted = Vec::new();
    for d in devices.iter().filter(|d| !halves.contains(d.name.as_str())) {
        wanted.push(What::Device {
            kind: d.kind.clone(),
            name: d.name.clone(),
        });
    }
    for name in rooms(devices, cameras) {
        wanted.push(What::Room { name: name.clone() });
    }
    for camera in cameras {
        wanted.push(What::Camera {
            name: camera.name.clone(),
        });
    }
    if !cameras.is_empty() {
        wanted.push(What::Cameras);
    }
    let mut wanted: Vec<_> = wanted.into_iter().map(|what| (what, None)).collect();
    for group in groups {
        let members: Vec<_> = devices
            .iter()
            .filter(|d| d.can_be_grouped() && group.devices.contains(&d.name))
            .map(|d| d.name.clone())
            .collect();
        if !members.is_empty() {
            let name = group.label.clone();
            wanted.push((What::Group { name }, Some(members)));
        }
    }
    wanted.retain(|(what, _)| what.ok());
    wanted
}

pub fn rooms<'a>(devices: &'a [Device], cameras: &'a [Camera]) -> Vec<&'a String> {
    let mut rooms = Vec::new();
    for room in devices
        .iter()
        .filter_map(|d| d.room.as_ref())
        .chain(cameras.iter().map(|c| &c.room))
    {
        if !rooms.contains(&room) {
            rooms.push(room);
        }
    }
    rooms
}

#[cfg(test)]
pub mod tests {
    use super::*;

    pub fn folder(name: &str) -> PathBuf {
        let name = format!("target/catalog-{name}-{}", std::process::id());
        fs::create_dir_all(&name).unwrap();
        name.into()
    }

    fn devices(list: Value) -> Vec<Device> {
        let list = list.as_array().unwrap().iter();
        list.map(|d| {
            let mut device = json!({"state":"unknown"});
            let fields = device.as_object_mut().unwrap();
            fields.extend(d.as_object().unwrap().clone());
            serde_json::from_value(device).unwrap()
        })
        .collect()
    }

    fn lamp(name: &str) -> Value {
        json!({"name":name,"kind":"light","room":"Deck"})
    }

    /// Each entry without its ID, and that.
    fn ids(catalog: &mut Catalog, list: Value, groups: &[Group]) -> HashMap<String, String> {
        let (list, complete) = catalog.list(&devices(list), &[], groups);
        assert!(complete);
        let list = list.into_iter().map(|mut entry| {
            let id = entry.as_object_mut().unwrap().remove("id").unwrap();
            (entry.to_string(), id.as_str().unwrap().to_owned())
        });
        list.collect()
    }

    fn device(name: &str) -> String {
        json!({"is":"device","name":name}).to_string()
    }

    fn id<'a>(list: &'a HashMap<String, String>, name: &str) -> &'a String {
        list.get(&device(name)).unwrap()
    }

    #[test]
    fn an_id_stays_with_one_thing_whatever_happens_to_it() {
        let folder = folder("ids");
        let file = folder.join("catalog.json");
        let mut catalog = Catalog::first(&file).unwrap();
        let first = ids(&mut catalog, json!([lamp("whelk"), lamp("limpet")]), &[]);
        assert!(id(&first, "whelk").len() == 12 && first.len() == 3);

        // Gone, also over a restart. Then something else has its name.
        assert!(!ids(&mut catalog, json!([lamp("limpet")]), &[]).contains_key(&device("whelk")));
        drop(catalog);
        let mut catalog = Catalog::load(&file).unwrap();
        let bolt = json!([{"name":"whelk","kind":"lock","door":"hatch"},
            {"name":"hatch","kind":"door"}, lamp("limpet")]);
        let other = ids(&mut catalog, bolt, &[]);
        assert!(!first.values().any(|old| old == id(&other, "whelk")));
        assert_eq!(id(&first, "limpet"), id(&other, "limpet"));
        // Two things had this name, and neither takes over the other's card.
        assert!(catalog.rename("device", "whelk", "conch").is_err());
        assert_eq!(
            first,
            ids(&mut catalog, json!([lamp("whelk"), lamp("limpet")]), &[])
        );

        // A new name for the same lamp. What comes under the old one is new.
        for (old, new) in [("limpet", "whelk"), ("absent", "conch"), ("limpet", "No!")] {
            assert!(catalog.rename("device", old, new).is_err());
        }
        assert!(catalog.rename("room", "limpet", "conch").is_err());
        catalog.rename("device", "limpet", "conch").unwrap();
        drop(catalog);
        let mut catalog = Catalog::load(&file).unwrap();
        let renamed = ids(&mut catalog, json!([lamp("conch"), lamp("limpet")]), &[]);
        assert_eq!(id(&renamed, "conch"), id(&first, "limpet"));
        assert!(!first.values().any(|old| old == id(&renamed, "limpet")));
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn half_a_door_has_no_card_and_a_group_has_only_what_is_there() {
        let folder = folder("doors");
        let mut catalog = Catalog::first(&folder.join("catalog.json")).unwrap();
        let groups = [Group {
            label: "Lamps".into(),
            devices: ["whelk", "gone", "kettle"].map(String::from).into(),
        }];
        let list = ids(
            &mut catalog,
            json!([
                {"name":"whole-bolt","kind":"lock","door":"whole-door"}, {"name":"whole-door","kind":"door"},
                {"name":"alone-door","kind":"door"}, {"name":"alone-bolt","kind":"lock"},
                {"name":"blind-bolt","kind":"lock","door":"unseen-door"},
                {"name":"lamp-bolt","kind":"lock","door":"whelk"},
                {"name":"one-bolt","kind":"lock","door":"both-door"},
                {"name":"two-bolt","kind":"lock","door":"both-door"}, {"name":"both-door","kind":"door"},
                lamp("whelk"), {"name":"kettle","kind":"plug"}
            ]),
            &groups,
        );
        let mut found: Vec<_> = list.into_keys().collect();
        found.sort();
        let mut right = vec![
            json!({"is":"room","name":"Deck"}).to_string(),
            json!({"is":"group","label":"Lamps","devices":["whelk"]}).to_string(),
        ];
        right.extend(["whole-bolt", "whole-door", "alone-door", "whelk", "kettle"].map(device));
        right.sort();
        assert_eq!(found, right);
        fs::remove_dir_all(folder).unwrap();
    }

    #[test]
    fn a_missing_or_damaged_file_is_never_replaced() {
        let folder = folder("damage");
        let file = folder.join("catalog.json");
        assert!(Catalog::load(&file).is_err() && !file.exists());
        drop(Catalog::first(&file).unwrap());
        assert!(Catalog::first(&file).is_err());
        let fan = r#"{"id":"k3f9x0q2m7ab","is":"device","kind":"fan","name":"gull-fan"}"#;
        let bolt = r#"{"id":"k3f9x0q2m7ab","is":"device","kind":"lock","name":"bolt"}"#;
        for text in [
            String::new(),
            format!("[{fan}"),
            format!("[{fan},{bolt}]"),
            format!("[{fan},{}]", fan.replace("k3f9", "aaaa")),
            format!("[{}]", fan.replace("k3f9", "K3f9")),
            format!("[{}]", fan.replace("\"kind\":\"fan\",", "")),
            format!("[{}]", fan.replace("\"is\"", "\"on\":true,\"is\"")),
        ] {
            fs::write(&file, &text).unwrap();
            assert!(Catalog::load(&file).is_err(), "{text}");
            assert_eq!(fs::read_to_string(&file).unwrap(), text);
        }
        fs::write(&file, format!("[{fan}]")).unwrap();
        // A second one can't write meanwhile.
        let open = Catalog::load(&file).unwrap();
        assert!(Catalog::load(&file).is_err());
        drop(open);
        fs::remove_dir_all(folder).unwrap();
    }
}
