//! What a notification to a parent's phone really says. Apple can read what we send, so that has only plain
//! words for its kind (`push.rs`). The phone asks here for the rest, and for the buttons that answer it.
use super::{credentials::Caller, inbox, tvs, work::Look};
use crate::{
    answer::{Answer, ok},
    fault::{Fault, not_found},
};
use api::types::{
    InboxItem, InboxItemKind, PhoneNotification, PhoneNotificationButton,
    PhoneNotificationButtonDoes as Does,
};
use uuid::Uuid;

/// As it is now. Nothing once it was answered, or is over.
pub fn read(look: &Look, caller: &Caller, about: Uuid) -> Result<Answer, Fault> {
    let theirs = |child| caller.may_act_for(child);
    let waiting = inbox::waiting(look)?;
    if let Some(item) = waiting.iter().find(|item| item.id == about) {
        return match theirs(item.child.id) {
            true => ok(&of_item(item)),
            false => Err(not_found()),
        };
    }
    if let Some((tv, children)) = tvs::asks(look, about)? {
        let mut buttons = vec![button(Does::WatchParents, "Parents")];
        buttons.extend(
            children
                .into_iter()
                .filter(|child| theirs(child.id))
                .map(|child| PhoneNotificationButton {
                    child_id: Some(child.id),
                    ..button(Does::WatchChild, &child.name)
                }),
        );
        buttons.push(button(Does::WatchNotNow, "Not now"));
        return ok(&PhoneNotification {
            title: format!("{tv}: who’s watching?"),
            text: "It stays off until somebody says so.".into(),
            buttons,
        });
    }
    if let Some((tv, child, minutes)) = tvs::watching_own(look, about)?
        && theirs(child.id)
    {
        return ok(&PhoneNotification {
            title: format!("{} started watching {tv}", child.name),
            text: format!("{minutes} min of their TV time"),
            buttons: Vec::new(),
        });
    }
    Err(not_found())
}

fn of_item(item: &InboxItem) -> PhoneNotification {
    let (child, title) = (&item.child.name, &item.title);
    let waits = match item.points {
        None | Some(0) => "Waiting for your OK".into(),
        Some(1) => "1 point · waiting for your OK".into(),
        Some(points) => format!("{points} points · waiting for your OK"),
    };
    let (title, text, buttons) = match item.kind {
        InboxItemKind::Completion | InboxItemKind::Routine => (
            format!("{child} finished {title}"),
            waits,
            vec![
                button(Does::Approve, "Approve"),
                button(Does::SendBack, "Send back"),
            ],
        ),
        // A no gives the points back and a yes means that somebody has to do it, so that is for the app.
        InboxItemKind::Redemption => (format!("{child} bought {title}"), waits, Vec::new()),
        InboxItemKind::TimeRequest => (
            format!("{child} is asking for more iPad time"),
            "Give 30 min, 1 hour or the rest of the day, or say no.".into(),
            vec![
                button(Does::Time30min, "30 min"),
                button(Does::Time1h, "1 hour"),
                button(Does::TimeAllDay, "Rest of the day"),
                button(Does::TimeNo, "No"),
            ],
        ),
    };
    PhoneNotification {
        title,
        text,
        buttons,
    }
}

fn button(does: Does, title: &str) -> PhoneNotificationButton {
    PhoneNotificationButton {
        child_id: None,
        does,
        title: title.into(),
    }
}
