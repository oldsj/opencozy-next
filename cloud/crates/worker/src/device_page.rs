//! `/device/session`, the link that opens a child's page in the app on their device. The device asks for
//! it with its signature, and it works once.
use crate::{door, fault::Fault, front, household, objects, signin::session_cookie};
use worker::{Env, Request, Response, ResponseBuilder};

/// Always a redirect: to the page, or to where the app sees that it needs a new link. And for the log
/// why it isn't the page.
pub async fn enter(
    request: &Request,
    env: &Env,
) -> Result<(Response, Option<&'static str>), Fault> {
    // A fault has been logged.
    let page = let_in(request, env).await.unwrap_or_default();
    let answer = ResponseBuilder::new().with_status(303);
    let Some(page) = page else {
        let answer = answer.with_header("Location", "/device/expired")?;
        return Ok((answer.empty(), Some("link_expired")));
    };
    // From now on this is the child's browser: neither a parent nor a wall is signed in here.
    let _ = front::sign_out(request, env, door::SESSION).await; // without its cookie it opens nothing
    let answer = answer.with_header("Location", "/kid")?.empty();
    for cookie in [
        door::set_cookie(door::DEVICE, &page, household::devices::PAGE_S),
        session_cookie("", 0),
        door::set_cookie(door::DISPLAY, "", 0),
    ] {
        answer.headers().append("Set-Cookie", &cookie)?;
    }
    Ok((answer, None))
}

async fn let_in(request: &Request, env: &Env) -> Result<Option<String>, Fault> {
    let url = request.url()?;
    let token = url.query_pairs().find(|(name, _)| name == "token");
    let Some((_, token)) = token.filter(|(_, token)| door::random(token)) else {
        return Ok(None);
    };
    // Another site's link would make a parent's browser a child's.
    if front::from_another_site(request, &url)? {
        return Ok(None);
    }
    let door = door::of_link(&token);
    let Some(leads) = front::leads(request, env, door.clone()).await? else {
        return Ok(None);
    };
    objects::household(env, &leads.store, &household::Call::OpenPage(door)).await
}
