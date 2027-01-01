//! The web app's own addresses, such as `/display`. None of them is a file, so Cloudflare asks us, and
//! gets the app's one page, which finds its way by itself.
use crate::fault::Fault;
use worker::{Env, Request, RequestInit, Response};

/// A missing file must be a 404 and not the page: an old version of the app would take the page for its
/// script, and browsers would keep it.
pub fn is_one(path: &str) -> bool {
    let not = [
        "/api/",
        "/signin",
        "/device/session",
        "/assets/",
        "/mcp",
        "/.well-known/",
    ];
    let mut parts = path.rsplit('/');
    let file = parts.next().is_some_and(|last| last.contains('.'));
    !file && !not.iter().any(|not| path.starts_with(not))
}

/// The page as Cloudflare serves it at `/`, with the headers of `web/public/_headers`.
pub async fn open(request: &Request, env: &Env) -> Result<Response, Fault> {
    let mut same = RequestInit::new();
    same.with_headers(request.headers().clone()); // "is my copy still good?" is one of them
    let mut page = request.url()?;
    page.set_path("/");
    page.set_query(None);
    Ok(env.assets("ASSETS")?.fetch(page, Some(same)).await?)
}
