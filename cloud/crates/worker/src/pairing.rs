//! A new wall screen, before it belongs to anybody. It gets a token and shows a code. A parent enters the
//! code, the household makes the token's door its own, and the wall may use the token.
use crate::{
    answer::{Answer, created, waiting},
    directory::{Call, Reply},
    door,
    fault::{Fault, must, refuse, refused},
    front::{self, Done},
    household::{self, displays},
    limit, objects,
    runtime::{now_ms, random},
    signin::session_cookie,
};
use api::{
    access::Kind,
    types::{NewDisplay, Pairing, PairingWait, PairingWaitStatus},
};
use worker::{Env, Request};

/// How long a code is good for.
const CODE_S: i64 = 10 * 60;
/// So that a wall whose code was entered in the last second can still ask.
const LONGER_S: i64 = 60;

/// A code for the wall to show, and a cookie with its token.
pub async fn start(request: &Request, env: &Env, done: &mut Done) -> Result<Answer, Fault> {
    limit::tries(request, env).await?;
    let (door, token) = door::new_token(Kind::Display, random()?);
    let code = door::new_code(6)?;
    let until = now_ms() / 1000 + CODE_S;
    let call = Call::Wait {
        door,
        code: door::of_wall_code(&code),
        network: door::network(request, env)?,
        until,
    };
    if !matches!(objects::directory(env, &call).await?, Reply::Done) {
        let words = "Too many displays are pairing. Try again in a few minutes.";
        return refuse(503, "pairing_busy", words);
    }
    done.cookies
        .push(door::waiting_cookie(&token, CODE_S + LONGER_S));
    created(&Pairing {
        code,
        expires_at: must(jiff::Timestamp::from_second(until).ok())?,
    })
}

/// Whether a parent has entered the code. A wall that didn't hear the answer can ask again.
pub async fn claim(request: &Request, env: &Env, done: &mut Done) -> Result<Answer, Fault> {
    limit::tries(request, env).await?;
    let gone = || {
        let words = "This pairing has expired. Start again for a new code.";
        refused(404, "pairing_expired", words)
    };
    let (door, token) = door::waiting_wall(request)?.ok_or_else(gone)?;
    let leads = match objects::directory(env, &Call::Find(door.clone())).await? {
        Reply::Leads(leads) => leads,
        Reply::Waiting => {
            return waiting(&PairingWait {
                status: PairingWaitStatus::Waiting,
            });
        }
        _ => return Err(gone()),
    };
    let call = household::Call::Claim(door);
    let answer: Option<Answer> = objects::household(env, &leads.store, &call).await?;
    let answer = answer.ok_or_else(gone)?;
    done.cookies
        .push(door::set_cookie(door::DISPLAY, &token, displays::LASTS_S));
    // From now on this is a shared screen: no parent is signed in here.
    if door::has_cookie(request, door::SESSION)? {
        let _ = front::sign_out(request, env, door::SESSION).await; // the wall's cookie counts before it anyway
        done.cookies.push(session_cookie("", 0));
    }
    Ok(answer)
}

/// The door of the wall that shows the code in this request of a parent. Whether they may pair one is for
/// their household to say.
pub async fn wall(request: &Request, env: &Env, body: &str) -> Result<Option<String>, Fault> {
    limit::tries(request, env).await?;
    let Ok(NewDisplay { code, .. }) = serde_json::from_str(body) else {
        return Ok(None); // the household says what is wrong with it
    };
    let call = Call::FindWall(door::of_wall_code(&code));
    Ok(match objects::directory(env, &call).await? {
        Reply::Wall(door) => Some(door),
        _ => None,
    })
}
