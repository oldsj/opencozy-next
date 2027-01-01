//! `/mcp`, the address that a parent adds to their own Claude as a connector. One message comes in and one answer goes
//! out. Nothing is kept in between, and Claude can't be sent anything by itself.
//!
//! **Three things have to be there before anything of a family is read:** a sign-in at Cloudflare Access for this
//! address, which is another one than for the pages; a family that has this person as a parent; and the yes of every
//! parent in it. The household checks the last two itself, with each message (`household/claude.rs`). Without an
//! application of its own at Access this address isn't there.
use crate::{
    APP_NAME, access_token,
    answer::{Answer, nothing},
    door,
    fault::{Fault, refuse, refused},
    front,
    household::{
        self,
        claude::{Limit, Reply},
        claude_tools::{self as tools, Wish},
        sign_in_first,
    },
    objects, settings,
};
use mcp::{About, Headers, Message};
use std::sync::LazyLock;
use worker::{Env, Request};

pub const PATH: &str = "/mcp";

/// The most bytes of a message.
const LONGEST: usize = 64 * 1024;

/// What Claude reads first. Nothing in it is about a person, and it is the same for everybody.
static INSTRUCTIONS: LazyLock<String> = LazyLock::new(|| {
    include_str!("connector.txt")
        .trim()
        .replace("{name}", APP_NAME)
});

/// What the log says of a message. The names are from our own lists, so it has no word of what was asked or answered.
#[derive(Default)]
pub struct Noted {
    tool: Option<&'static str>,
    /// How it went.
    what: Option<&'static str>,
    /// Bytes in and out.
    pub sizes: (usize, usize),
}

impl Noted {
    pub fn name(&self) -> String {
        self.tool
            .map_or_else(|| "mcp".into(), |tool| format!("mcp_{tool}"))
    }

    pub fn code(&self) -> Option<String> {
        self.what.map(str::to_owned)
    }
}

/// Access also takes a cookie, so a page somewhere could make a browser send something here. Claude is no page.
fn need_no_page(request: &Request) -> Result<(), Fault> {
    let headers = request.headers();
    let site = headers.get("Sec-Fetch-Site")?;
    if headers.get("Origin")?.is_some() || site.is_some_and(|site| site != "none") {
        return refuse(403, "cross_origin", "Cross-origin request refused.");
    }
    Ok(())
}

pub async fn answer(request: &mut Request, env: &Env, noted: &mut Noted) -> Result<Answer, Fault> {
    if settings::claude_audience(env).is_none() {
        return refuse(404, "not_found", "Not found.");
    }
    need_no_page(request)?;
    let address = access_token::check_for_claude(request, env).await?;
    let address = address.ok_or_else(sign_in_first)?;
    if request.inner().method() != "POST" {
        return refuse(405, "method_not_allowed", "That isn't possible here."); // there is no stream to give
    }
    let body = front::body(request, LONGEST).await?;
    noted.sizes.0 = body.len();
    let header = |name| request.headers().get(name);
    let (version, method) = (header("MCP-Protocol-Version")?, header("Mcp-Method")?);
    let name = header("Mcp-Name")?;
    let headers = Headers {
        version: version.as_deref(),
        method: method.as_deref(),
        name: name.as_deref(),
    };
    let message = mcp::read(headers, body.as_bytes(), &about());
    // Read here, so that all that goes on is one of our own types. What isn't counts as a message all the same.
    let wish = match &message {
        Message::Done(_) => Ok(Wish::Nothing),
        Message::Use { tool, sent, .. } => {
            noted.tool = tools::named(tool);
            tools::read(tool, sent)
        }
    };
    let (wish, unread) = match wish {
        Ok(wish) => (wish, None),
        Err(why) => (Wish::Nothing, Some(why)),
    };

    let reply = ask(request, env, address, wish).await?;
    let (reply, what) = match message {
        // 403 and not 401, which would have Claude ask the person to sign in again and again.
        _ if matches!(reply, Reply::Stranger) => return Err(nobody()),
        Message::Done(_) if matches!(reply, Reply::TooMuch(_)) => {
            return refuse(429, "too_many_requests", "Too many messages. Wait a minute.");
        }
        Message::Done(done) => (done, "hello"),
        Message::Use { asked, .. } => match (reply, unread) {
            (Reply::TooMuch(limit), _) => (asked.wrong(too_much(limit)), "too_much"),
            (Reply::Off, _) => (
                asked.wrong(&format!(
                    "Claude is switched off in {APP_NAME}, so nothing was looked at. Every parent has to switch it on, in {APP_NAME} itself. Tell the person that, and don't try again until they say that it is on."
                )),
                "off",
            ),
            (_, Some(why)) => (asked.wrong(why), "wrong"),
            (Reply::Wrong(why), _) => (asked.wrong(&why), "wrong"),
            (Reply::Told(told), _) => (asked.answer(&told), "told"),
            (Reply::Stranger, _) => return Err(nobody()),
        },
    };
    noted.what = Some(what);
    let json = reply.body.map(|body| body.to_string());
    noted.sizes.1 = json.as_ref().map_or(0, String::len);
    Ok(Answer {
        status: reply.status,
        json,
        ..nothing()?
    })
}

/// Who it is, by the address that Access vouches for, and what their household says. This is the one place that goes from
/// a sign-in to a family.
async fn ask(request: &Request, env: &Env, address: String, wish: Wish) -> Result<Reply, Fault> {
    let door = door::of_address(env, &address).ok_or_else(nobody)?;
    let leads = front::leads(request, env, door).await?.ok_or_else(nobody)?;
    if !leads.started {
        return refuse(403, "not_started", "Your family hasn't moved here yet.");
    }
    objects::household(
        env,
        &leads.store,
        &household::Call::Claude { address, wish },
    )
    .await
}

fn nobody() -> Fault {
    refused(
        403,
        "no_adult",
        "No family here has a parent with this address.",
    )
}

const fn too_much(limit: Limit) -> &'static str {
    match limit {
        Limit::Minute => {
            "That was too much for one minute, so nothing was looked at. Go on in a minute, with fewer questions."
        }
        Limit::Hour => {
            "That was too much for one hour, so nothing was looked at. Tell the person to go on later."
        }
        Limit::Proposals => {
            "Those were too many proposals for one hour, so this one isn't there. Looking still works. Tell the person to go on later."
        }
        Limit::Day => {
            "Claude has read as much here as it may in one day, so nothing was looked at. Tell the person to go on tomorrow. The app itself still works."
        }
    }
}

fn about() -> About {
    About {
        name: APP_NAME,
        version: env!("CARGO_PKG_VERSION"),
        instructions: &INSTRUCTIONS,
        tools: tools::described(),
    }
}
