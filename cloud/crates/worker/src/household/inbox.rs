//! What waits for a parent. Each area keeps its own questions; here they come together.
use super::{
    credentials::Caller,
    push::{self, What},
    rewards, screen_time, today, tvs,
    work::{Change, Look},
};
use crate::{
    answer::{Answer, ok},
    fault::{Fault, not_found, refused},
};
use api::{
    requests::{InboxChange, InboxRead},
    types::{Inbox, InboxItem, InboxItemKind, TimeChoice},
};
use uuid::Uuid;

/// The most that the inbox shows.
const SHOWN: usize = 200;

/// A parent's answer.
pub enum Decision {
    Yes,
    No {
        reason: Option<String>,
    },
    /// How much more time, for a child who asked for some.
    Time(TimeChoice),
}

type Waiting = fn(&Look) -> Result<Vec<InboxItem>, Fault>;
/// `None` if the item isn't this area's.
type Decide = fn(&Change, &Caller, Uuid, &Decision) -> Result<Option<Answer>, Fault>;

/// Everybody who asks parents something. One line per area.
const AREAS: &[(Waiting, Decide)] = &[
    (rewards::waiting, rewards::decide),
    (screen_time::waiting, screen_time::decide),
    (today::waiting, today::decide),
];

/// For the areas whose questions have a yes or a no.
pub fn not_a_time_request() -> Fault {
    let words = "Only a request for more time is answered this way.";
    refused(422, "not_a_time_request", words)
}

/// All that waits, whoever asks.
pub fn waiting(look: &Look) -> Result<Vec<InboxItem>, Fault> {
    let mut items = Vec::new();
    for (waiting, _) in AREAS {
        items.extend(waiting(look)?);
    }
    Ok(items)
}

/// What parents are told about: all of that, and each TV that asks who is watching, which has no kind.
pub fn asked(look: &Look) -> Result<Vec<(Uuid, Option<InboxItemKind>)>, Fault> {
    let questions = tvs::questions(look)?;
    let mut asked: Vec<_> = questions.into_iter().map(|id| (id, None)).collect();
    asked.extend(waiting(look)?.iter().map(|item| (item.id, Some(item.kind))));
    Ok(asked)
}

pub fn read(look: &Look, caller: &Caller, wanted: InboxRead) -> Result<Answer, Fault> {
    let InboxRead::GetInbox = wanted;
    let mut items = waiting(look)?;
    items.retain(|item| caller.may_act_for(item.child.id));
    items.sort_by_key(|item| item.submitted_at);
    items.truncate(SHOWN);
    ok(&Inbox {
        items,
        tvs: tvs::asking(look, caller)?,
    })
}

pub fn change(change: &Change, caller: &Caller, wanted: InboxChange) -> Result<Answer, Fault> {
    let (item, decision) = match wanted {
        InboxChange::ApproveInboxItem { item_id, .. } => (item_id, Decision::Yes),
        InboxChange::RejectInboxItem { item_id, body } => (
            item_id,
            Decision::No {
                reason: body.reason,
            },
        ),
        InboxChange::AnswerInboxItem { item_id, body } => (item_id, Decision::Time(body.choice)),
    };
    for (_, decide) in AREAS {
        if let Some(answer) = decide(change, caller, item, &decision)? {
            push::parents(change, What::Answered(item))?;
            return Ok(answer);
        }
    }
    Err(not_found())
}
