//! The household's blocked websites: game portals always, and games while a child has no iPad time
//! running. The children's iPads enforce them, and so does the router. Every name covers its subdomains.
use super::{
    live::Topic,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, ok},
    fault::{Fault, refuse},
};
use api::types::{WebFilter, WebFilterEdit};
use serde_json::json;
use std::collections::BTreeSet;

pub const STEPS: &[&str] = &["
    CREATE TABLE blocked_site (
        name TEXT PRIMARY KEY,
        portal INTEGER NOT NULL CHECK (portal IN (0, 1)) -- always blocked
    ) STRICT;
"];

/// Both lists, sorted.
pub fn lists(look: &Look) -> Result<WebFilter, Fault> {
    let names = |portal: bool| {
        look.rows(
            "SELECT json_quote(name) AS json FROM blocked_site WHERE portal = ?1->>'portal' ORDER BY name",
            json!({"portal": i64::from(portal)}),
        )
    };
    Ok(WebFilter {
        game_portals: names(true)?,
        games: names(false)?,
    })
}

pub fn set(change: &Change, edit: &WebFilterEdit) -> Result<Answer, Fault> {
    let (portals, games) = (tidy(&edit.game_portals)?, tidy(&edit.games)?);
    if let Some(name) = games.intersection(&portals).next() {
        let words = format!("{name} is on both lists: a game portal is always blocked.");
        return refuse(422, "on_both_lists", words);
    }
    change.run("DELETE FROM blocked_site", json!({}))?;
    change.run(
        "INSERT INTO blocked_site (name, portal)
         SELECT value, 1 FROM json_each(?1->'portals') UNION ALL SELECT value, 0 FROM json_each(?1->'games')",
        json!({"portals": portals, "games": games}),
    )?;
    change.tell(Topic::Today, None); // an iPad reads them with its screen time
    ok(&lists(change)?)
}

/// The names as people type them: with spaces, capitals, a dot at the end, or twice.
fn tidy(typed: &[String]) -> Result<BTreeSet<String>, Fault> {
    let mut names = BTreeSet::new();
    for typed in typed.iter().map(|typed| typed.trim()) {
        let name = typed.to_ascii_lowercase();
        let name = name.strip_suffix('.').unwrap_or(&name);
        if name.is_empty() {
            continue;
        }
        if !is_website(name) {
            let shown: String = typed.chars().take(80).collect();
            let words = format!("“{shown}” isn’t a website name like example.com.");
            return refuse(422, "invalid_domain", words);
        }
        names.insert(name.to_owned());
    }
    Ok(names)
}

fn is_website(name: &str) -> bool {
    let part = |part: &str| {
        let letters = |byte: u8| byte.is_ascii_lowercase() || byte.is_ascii_digit() || byte == b'-';
        let hyphen = part.starts_with('-') || part.ends_with('-');
        (1..=63).contains(&part.len()) && part.bytes().all(letters) && !hyphen
    };
    name.len() <= 253 && name.contains('.') && name.split('.').all(part)
}
