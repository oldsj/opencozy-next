//! `/signin`, the one page address that Cloudflare Access stands in front of. A browser gets a session,
//! the iPhone app a code that it swaps for one. It always answers with a redirect.
use crate::{
    access_token::{self, Checked},
    directory, door,
    fault::Fault,
    household::{self, sessions::Gives},
    objects,
};
use worker::{Env, Request, Response, ResponseBuilder, Url};

/// Where the iPhone app gets its code back. Only the app that opened the sheet receives it.
const APP: &str = "opencozy://signin";

/// Why somebody didn't get in, as the sign-in page and the app know it.
enum No {
    Adult,
    Proof,
    /// This is a child's device, where no parent signs in.
    KidDevice,
}

impl From<Fault> for No {
    fn from(_: Fault) -> Self {
        Self::Proof // it has been logged
    }
}

/// The redirect, and for the log why it wasn't a sign-in.
pub async fn enter(
    request: &Request,
    env: &Env,
) -> Result<(Response, Option<&'static str>), Fault> {
    let url = request.url()?;
    let asked = |name| {
        let mut pairs = url.query_pairs();
        pairs
            .find(|(known, _)| known == name)
            .map(|(_, value)| value)
    };
    let for_app = asked("for").is_some_and(|who| who == "app");
    let challenge = asked("challenge").unwrap_or_default().into_owned();
    let entered = match for_app {
        true if !door::random(&challenge) => Err(No::Proof),
        true => let_in(request, env, Gives::Code { challenge }).await,
        false => {
            let before = door::cookie(request, door::SESSION)?.map(|before| before.door());
            let_in(request, env, Gives::Session { before }).await
        }
    };

    let answer = ResponseBuilder::new().with_status(303);
    Ok(match entered {
        Ok(code) if for_app => {
            let to = format!("{APP}?code={code}");
            (answer.with_header("Location", &to)?.empty(), None)
        }
        Ok(session) => {
            let next = asked("next").and_then(|next| ours(&url, &next));
            let cookie = session_cookie(&session, household::sessions::WEB_S);
            let answer = answer
                .with_header("Location", next.as_deref().unwrap_or("/"))?
                .with_header("Set-Cookie", &cookie)?;
            (answer.empty(), None)
        }
        Err(no) => {
            let why = match no {
                No::Adult => "no_adult",
                No::Proof => "sign_in_failed",
                No::KidDevice => "kid_device",
            };
            let page = if for_app { APP } else { "/login" };
            let to = format!("{page}?error={why}");
            (answer.with_header("Location", &to)?.empty(), Some(why))
        }
    })
}

/// The new session or code.
async fn let_in(request: &Request, env: &Env, gives: Gives) -> Result<String, No> {
    if door::has_cookie(request, door::DEVICE)? {
        return Err(No::KidDevice);
    }
    let checked = access_token::check(request, env).await?;
    let Checked {
        address,
        token,
        until,
    } = checked.ok_or(No::Proof)?;
    let call = directory::Call::Enter {
        token,
        until,
        address: door::of_address(env, &address).ok_or(No::Proof)?,
    };
    let store = match objects::directory(env, &call).await? {
        directory::Reply::Leads(leads) => leads.store,
        directory::Reply::Nowhere => return Err(No::Adult),
        directory::Reply::Used | directory::Reply::Done => return Err(No::Proof),
    };
    let call = household::Call::Enter { address, gives };
    let secret: Option<String> = objects::household(env, &store, &call).await?;
    secret.ok_or(No::Adult)
}

pub fn session_cookie(value: &str, seconds: i64) -> String {
    let name = door::SESSION;
    format!("{name}={value}; Path=/; Max-Age={seconds}; HttpOnly; Secure; SameSite=Lax")
}

/// A page of this app to go on to. Nothing else, so that a link can't use our sign-in to lead
/// somebody astray.
fn ours(here: &Url, next: &str) -> Option<String> {
    if !next.starts_with('/') {
        return None;
    }
    // Browsers read `//other.example` and `/\other.example` as another site, and so does this.
    let to = here.join(next).ok()?;
    let path = to.path();
    let under = |root: &str| path == root || path.starts_with(&format!("{root}/"));
    let elsewhere = to.origin() != here.origin() || path.starts_with("//");
    if elsewhere || ["/api", "/signin", "/login"].into_iter().any(under) {
        return None;
    }
    let tail = |mark: char, text: Option<&str>| text.map(|text| format!("{mark}{text}"));
    let query = tail('?', to.query()).unwrap_or_default();
    let fragment = tail('#', to.fragment()).unwrap_or_default();
    Some(format!("{path}{query}{fragment}"))
}
