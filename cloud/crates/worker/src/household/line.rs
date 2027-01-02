//! The line of the house: one WebSocket on which it hears at once which TVs may be online and whose games may
//! pass (`openHouseLine` in the contract), in place of asking for it every few seconds (`house.rs`).
//!
//! It guards children's time, so it never gives more than the two GETs would at that moment: every state is
//! worked out anew by the same code, for a key that is looked up again. In doubt the line closes without a word.
//! The house then counts down what it has, and asks.
//!
//! The runtime keeps the line while the household sleeps. So whatever has to outlast that is in `Line`, which the
//! runtime keeps with the socket.
use super::{
    Asked, Household, allowed,
    credentials::{self, Caller},
    house,
    live::{self, Told, Topic},
    not_started, restore, sign_in_first,
    work::Look,
};
use crate::{
    directory::{self, Leads},
    fault::{Fault, must, refuse},
    objects,
};
use api::{
    Operation, Parameters,
    types::{GetGamesAllowancesAnswerAllowancesItem, TvAllowance},
};
use serde::{Deserialize, Serialize};
use worker::{Response, State, WebSocket, WebSocketIncomingMessage, WebSocketPair};

/// What these sockets are marked with, next to their key's ID.
const TAG: &str = "line";
/// The one thing that the house says. It counts as a question.
const RENEW: &str = "renew";
/// It says so about every 25 seconds. Sooner than this is a mistake in its program.
const RENEW_EVERY_S: i64 = 5;
/// For one household. A house needs one for each of its keys.
const MOST: usize = 8;
/// The same with those that are closed here but not yet at the other end. The runtime keeps them until then.
const MOST_KEPT: usize = 32;
/// How long the line goes by what the Directory said: the first `renew` after that has it asked again. The Worker
/// remembers it for a minute (`front.rs`), and with a `renew` every 25 seconds this is less.
const ASK_DIRECTORY_S: i64 = 30;

/// Whose line this is.
#[derive(Serialize, Deserialize)]
struct Line {
    /// Its key, as every table knows it: nobody can sign in with this.
    door: String,
    renewed: Option<i64>,
    /// Since when it goes by what the Directory said.
    checked: i64,
}

/// All that the house hears. A part that its key isn't for isn't there.
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct Allowed {
    server_time: jiff::Timestamp,
    #[serde(skip_serializing_if = "Option::is_none")]
    tvs: Option<Vec<TvAllowance>>,
    #[serde(skip_serializing_if = "Option::is_none")]
    games: Option<Vec<GetGamesAllowancesAnswerAllowancesItem>>,
}

pub fn is_one(tags: &[String]) -> bool {
    tags.iter().any(|tag| tag == TAG)
}

/// Whether it is still open on this side. What a closed one says doesn't count, and it hears nothing.
fn is_open(line: &WebSocket) -> bool {
    line.as_ref().ready_state() == web_sys::WebSocket::OPEN
}

fn lines(state: &State) -> impl Iterator<Item = WebSocket> {
    let all = state.get_websockets_with_tag(TAG);
    all.into_iter().filter(is_open)
}

pub async fn open(household: &Household, asked: &Asked) -> Result<Response, Fault> {
    let door = asked.shown.door();
    let checked = at_home(household, &door).await?;
    // From here on nothing waits. So whatever ends this line from now on finds it among the others.
    let now = household.now()?;
    let (_, _, caller) = household.admit(asked, &now)?;
    let look = Look::new(&household.store, &now);
    let first = words(&look, &caller, || house::tvs_now(&look))?;

    let whose = caller.id.to_string();
    let others = lines(&household.state)
        .filter(|line| !household.state.get_tags(line).contains(&whose))
        .count();
    let kept = household.state.get_websockets_with_tag(TAG).len();
    if others >= MOST || kept >= MOST_KEPT {
        let words = format!("A household can have {MOST} lines at a time.");
        return refuse(429, "too_many_lines", words);
    }
    live::end(&household.state, &[caller.id]); // the one it had before

    let WebSocketPair { client, server } = WebSocketPair::new()?;
    server.serialize_attachment(Line {
        door,
        renewed: None,
        checked,
    })?;
    let tags = [whose.as_str(), TAG];
    household.state.accept_websocket_with_tags(&server, &tags);
    server.send_with_str(first)?;
    Ok(Response::from_websocket(client)?)
}

/// The house says something, or somebody who has its key.
pub async fn heard(household: &Household, line: &WebSocket, message: &WebSocketIncomingMessage) {
    if !is_open(line) {
        return;
    }
    let renews = matches!(message, WebSocketIncomingMessage::String(text) if text == RENEW);
    if !renews || renew(household, line).await.is_err() {
        live::hang_up(line);
    }
    household.settle().await;
}

/// The house asks, and that is noted as for the GET.
async fn renew(household: &Household, line: &WebSocket) -> Result<(), Fault> {
    let at = household.at()?.0;
    let mut itself = attached(line)?;
    if itself.renewed.is_some_and(|last| at - last < RENEW_EVERY_S) {
        return refuse(429, "too_often", "That was too soon.");
    }
    itself.renewed = Some(at); // before anything waits, or the next one could come in between
    line.serialize_attachment(&itself)?;
    if at - itself.checked >= ASK_DIRECTORY_S {
        let checked = at_home(household, &itself.door).await?;
        if !is_open(line) {
            return Ok(()); // it was closed meanwhile
        }
        itself = attached(line)?;
        itself.checked = checked;
        line.serialize_attachment(&itself)?;
    }
    let now = household.now()?;
    let caller = credentials::behind(&household.store, &now, &itself.door)?;
    let caller = caller.ok_or_else(sign_in_first)?;
    credentials::note_used(&household.store, &now, &caller)?;
    let all = household.change(&now, |change| {
        words(change, &caller, || house::tvs_asked(change))
    })?;
    line.send_with_str(all)?;
    Ok(())
}

/// Tells the house after a change, if it could be about what a line says. Nobody asked, so it isn't noted.
///
/// What a TV may do follows from the TVs, the children and the family's time zone, and whose games may pass from the
/// children and their iPad time. Whoever changes one of these tells its topic, for the screens.
pub fn tell(household: &Household, told: &[Told]) {
    let about = |topics: &[Topic]| told.iter().any(|told| topics.contains(&told.topic));
    let tvs = about(&[Topic::Tv, Topic::Children, Topic::Household]);
    let games = about(&[Topic::Today, Topic::Children]);
    if !tvs && !games {
        return;
    }
    for line in lines(&household.state) {
        let says = || {
            let now = household.now()?;
            let caller = credentials::behind(&household.store, &now, &attached(&line)?.door)?;
            let caller = caller.ok_or_else(sign_in_first)?;
            let look = Look::new(&household.store, &now);
            let (gate, portal) = may(&look, &caller);
            if gate && tvs || portal && games {
                line.send_with_str(words(&look, &caller, || house::tvs_now(&look))?)?;
            }
            Ok::<_, Fault>(())
        };
        if says().is_err() {
            live::hang_up(&line);
        }
    }
}

/// The family goes back to the server it had before, so the house may not go by this one any more.
pub fn close_all(household: &Household) {
    let before = household.lines_closed.get();
    household.lines_closed.set(before.wrapping_add(1));
    lines(&household.state).for_each(|line| live::hang_up(&line));
}

/// Whether the Directory says that the family is here and has started, and when it was asked. This object can't
/// know: one that was given up as lost never hears that another has the family now (`restore.rs`).
async fn at_home(household: &Household, door: &str) -> Result<i64, Fault> {
    let at = household.at()?.0;
    let closed = household.lines_closed.get();
    let call = directory::Call::Find(door.to_owned());
    let found = objects::in_time(objects::directory(&household.env, &call)).await?;
    let directory::Reply::Leads(Leads { store, started }) = found else {
        return Err(sign_in_first());
    };
    if !objects::is_named(&household.env, &household.state, &store)? {
        return restore::moved();
    }
    // All lines were closed while the Directory answered, perhaps with what it knew before that.
    if !started || household.lines_closed.get() != closed {
        return Err(not_started());
    }
    Ok(at)
}

fn attached(line: &WebSocket) -> Result<Line, Fault> {
    must(line.deserialize_attachment()?)
}

/// Whether this key may ask about TVs, and about games.
fn may(look: &Look, caller: &Caller) -> (bool, bool) {
    let may = |operation: Operation| {
        allowed(look, operation.rule(), &Parameters::default(), caller).is_ok()
    };
    (
        may(Operation::TvAllowances),
        may(Operation::GetGamesAllowances),
    )
}

/// What the line says now.
fn words(
    look: &Look,
    caller: &Caller,
    tvs: impl FnOnce() -> Result<Vec<TvAllowance>, Fault>,
) -> Result<String, Fault> {
    let (gate, portal) = may(look, caller);
    if !gate && !portal {
        return refuse(403, "forbidden", "You can't do this.");
    }
    let all = Allowed {
        server_time: look.time()?,
        tvs: gate.then(tvs).transpose()?,
        games: portal.then(|| house::games_now(look, caller)).transpose()?,
    };
    Ok(serde_json::to_string(&all)?)
}
