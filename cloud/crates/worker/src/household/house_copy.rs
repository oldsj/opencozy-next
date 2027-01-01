//! What the house fetches each night, so that there is a copy outside the server: the newest backup, still sealed, and
//! what each child has, in words. Both are about the whole family, so a key for some of its children gets neither.
//! Fetching changes nothing here.
use super::{
    Asked, Household, backup,
    credentials::Caller,
    people, screen_time,
    since_switch::{self, Have, Total},
    work::Look,
};
use crate::{
    APP_NAME,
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
        "{APP_NAME}: points and screen time\n{}\n",
        at.strftime("%A, %B %-d, %Y, %-I:%M %p %Z")
    );
    let moved = since_switch::moved(look)?;
    let (archived, children): (Vec<_>, Vec<_>) = people::children(look, None)?
        .into_iter()
        .partition(|child| child.archived);
    for (child, looks) in children.iter().zip(looks(&children)?) {
        let Have { brought, now, .. } = since_switch::have(look, child)?;
        text += &format!("\n{looks}\n");
        let mut line = |words: String| text += &format!("  {words}\n");
        line(format!("Now: {}", all(now, "")));
        if let Some(then) = brought {
            let since = Total {
                points: now.points - then.points,
                ipad: now.ipad - then.ipad,
                tv: now.tv - then.tv,
            };
            line(format!("When the family moved here: {}", all(then, "")));
            line(format!("Since then: {}", all(since, "+")));
        } else if moved {
            line("New since the family moved here".into());
        }
        let (rewards, chores) = since_switch::owed(look, child.id)?;
        if rewards > 0 {
            line(format!(
                "Not handed over yet: rewards for {rewards} points, which are off the points already"
            ));
        }
        if chores > 0 {
            line(format!(
                "Not in the points yet: {chores} for finished chores that wait for a parent"
            ));
        }
        let started = screen_time::started(look, child.id)?;
        if started > 0 {
            line(format!(
                "Not in the iPad time: {} that was started and isn't used up",
                time(started, "")
            ));
        }
    }
    if !archived.is_empty() {
        text += &format!(
            "\nArchived children who aren't listed: {}\n",
            archived.len()
        );
    }
    text +=
        &format!("\nFor a parent, if {APP_NAME} is gone and the family goes on in another app:\n");
    if moved {
        text += "- If that app still has the numbers from the day of the move, add or take off only what stands under \"Since then\". A child who is new gets \"Now\".\n";
    }
    text += "- If that app is empty, enter what stands under \"Now\".\n";
    Ok(words(text))
}

/// How each child is called there: the first letter and the color. Two who would look the same are told apart by who
/// was added first, which is the order they come in.
fn looks(children: &[Child]) -> Result<Vec<String>, Fault> {
    let mut all = Vec::new();
    for child in children {
        let mut letters = child.name.chars().filter(|letter| letter.is_alphanumeric());
        // The only letter would be the whole name. In writing without capitals, such as Chinese or Korean, the first one
        // can be a whole surname.
        let first = letters.next().filter(|_| letters.next().is_some());
        let first = first.filter(|letter| letter.is_uppercase() || letter.is_lowercase());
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

/// `plus` stands before what is more than nothing.
fn all(Total { points, ipad, tv }: Total, plus: &str) -> String {
    let sign = if points > 0 { plus } else { "" };
    let (ipad, tv) = (time(ipad, plus), time(tv, plus));
    format!("points {sign}{points}, iPad {ipad}, TV {tv}")
}

fn time(seconds: i64, plus: &str) -> String {
    let sign = match seconds {
        1.. => plus,
        0 => "",
        _ => "-",
    };
    let (minutes, rest) = (seconds.abs() / 60, seconds.abs() % 60);
    match rest {
        0 => format!("{sign}{minutes} min"),
        rest => format!("{sign}{minutes} min {rest} sec"),
    }
}
