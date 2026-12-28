//! What the house fetches each night, so that there is a copy outside the server: the newest backup, still sealed, and
//! what each child has, in words. Both are about the whole family, so a key for some of its children gets neither.
//! Fetching changes nothing here.
use super::{
    Asked, Household, backup,
    credentials::Caller,
    people,
    since_switch::{self, Have, Total},
    work::Look,
};
use crate::{
    answer::{Answer, file, words},
    fault::{Fault, refuse, refused},
};
use api::types::Child;
use serde_json::{Value, json};

/// The name of the newest backup. The Worker sends the file itself (`front.rs`), past this object's memory.
pub async fn backup(household: &Household, asked: &Asked) -> Result<Answer, Fault> {
    let (.., caller) = household.admit(asked, &household.now()?)?;
    whole_family(&caller)?;
    match backup::newest(household).await? {
        Some(name) => Ok(file(name)),
        None => Err(none_yet()),
    }
}

pub fn none_yet() -> Fault {
    refused(404, "no_backup", "There is no backup yet.")
}

fn whole_family(caller: &Caller) -> Result<(), Fault> {
    match caller.is_for_all_children() {
        true => Ok(()),
        false => refuse(403, "forbidden", "This key isn't for all children."),
    }
}

/// What a parent needs to go on elsewhere. It leaves the server, so it has no name in it and nothing else that
/// somebody wrote.
pub fn totals(look: &Look, caller: &Caller) -> Result<Answer, Fault> {
    whole_family(caller)?;
    let at = look.time()?.to_zoned_datetime(look.now.zone.clone());
    let mut text = format!(
        "OpenCozy: points and screen time\n{}\n",
        at.strftime("%A, %B %-d, %Y, %-I:%M %p %Z")
    );
    let moved = since_switch::moved(look)?;
    let mut children = people::children(look, None)?;
    children.retain(|child| !child.archived);
    for (child, looks) in children.iter().zip(looks(&children)?) {
        let Have {
            brought,
            now,
            running,
        } = since_switch::have(look, child)?;
        text += &format!("\n{looks}\n  Now: {}\n", all(now));
        if running {
            text += "  Some of the time is running, so it can still change.\n";
        }
        match brought {
            Some(then) => text += &format!("  When the family moved here: {}\n", all(then)),
            None if moved => text += "  New since the family moved here\n",
            None => {}
        }
    }
    text += "\nFor a parent: with these numbers the family can go on in another app if OpenCozy is gone.\n";
    Ok(words(text))
}

/// How each child is called there: the first letter and the color. Two who would look the same are told apart by who
/// was added first, which is the order they come in.
fn looks(children: &[Child]) -> Result<Vec<String>, Fault> {
    let mut all = Vec::new();
    for child in children {
        let mut letters = child.name.chars().filter(|letter| letter.is_alphanumeric());
        // The only letter would be the whole name.
        let first = letters.next().filter(|_| letters.next().is_some());
        let first = first.map_or_else(|| "?".into(), |letter| letter.to_uppercase().to_string());
        let color: Value = json!(child.color);
        all.push(format!("{first}, {}", color.as_str().unwrap_or_default()));
    }
    let same = |look: &String, among: &[String]| among.iter().filter(|one| *one == look).count();
    let told_apart = all.iter().enumerate().map(|(at, look)| {
        if same(look, &all) == 1 {
            return look.clone();
        }
        let place = same(look, all.get(..=at).unwrap_or_default());
        let th = match place {
            1 => "st",
            2 => "nd",
            3 => "rd",
            _ => "th", // there are at most 20
        };
        format!("{look}, the {place}{th} added")
    });
    Ok(told_apart.collect())
}

fn all(total: Total) -> String {
    let time = |seconds: i64| match seconds % 60 {
        0 => format!("{} min", seconds / 60),
        rest => format!("{} min {rest} sec", seconds / 60),
    };
    let Total { points, ipad, tv } = total;
    format!("points {points}, iPad {}, TV {}", time(ipad), time(tv))
}
