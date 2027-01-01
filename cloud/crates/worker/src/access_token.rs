//! Who is signing in: the token that Cloudflare Access adds to a request for `/signin`, checked again
//! here. So a wrong route or a missing rule in Access lets nobody in, instead of everybody.
//!
//! A parent's own Claude brings one with every message to `/mcp`. It is from another application at Access, so neither
//! opens what is behind the other.
//!
//! The check is the `jsonwebtoken` crate's: signature, issuer, audience and times. Ours are only the
//! rules that this app adds (`Claims::fit`) and the keeping of Access's keys.
//!
//! There is no other way to sign in, on any machine. For tests and `make dev`, `local/world.mjs`
//! stands in for Access: it signs tokens with a key it has just made, and answers when the Worker asks
//! for the keys.
use crate::{
    fault::Fault,
    runtime::{hash, now_ms, read},
    settings,
};
use jsonwebtoken::{
    Algorithm, DecodingKey, Validation,
    dangerous::insecure_decode,
    decode,
    jwk::{AlgorithmParameters, Jwk},
};
use serde::Deserialize;
use std::cell::RefCell;
use worker::{Env, Fetch, Method, Request, RequestInit, RequestRedirect};

/// A token can be good for a day or a month. As proof of a sign-in just now, two minutes.
const OLDEST_S: i64 = 120;
/// How far Access's clock and ours may be apart.
const SKEW_S: u32 = 5;
const KEEP_KEYS_MS: i64 = 60 * 60 * 1000;
const ASK_AT_MOST_EVERY_MS: i64 = 60 * 1000;
/// The same while there are no keys at all, so that whoever tries again soon gets in.
const ASK_AGAIN_MS: i64 = 10 * 1000;
const LONGEST_KEYS: usize = 100_000;
/// How long somebody who signs in waits for Access's keys.
const PATIENCE_MS: u32 = 5_000;

/// A token that passed every check here. Whether it was used before is for the Directory to say.
pub struct Checked {
    pub address: String,
    /// Knows the token again. Made from what Access signed: a signature might be written in two ways.
    pub token: String,
    /// When it is too old to be tried again, in seconds since 1970.
    pub until: i64,
}

#[derive(Deserialize)]
struct Claims {
    iss: String,
    aud: Vec<String>,
    iat: i64,
    email: String,
}

impl Claims {
    /// What this app asks beyond the crate's check. The crate takes a token that is for others too, or
    /// from others too.
    fn fit(&self, issuer: &str, audience: &str, now: i64) -> bool {
        let ours_alone = self.iss == issuer && self.aud == [audience];
        ours_alone && self.iat <= now + i64::from(SKEW_S) && !self.email.is_empty()
    }

    fn until(&self) -> i64 {
        self.iat.saturating_add(OLDEST_S)
    }
}

#[derive(Deserialize)]
struct Keys {
    keys: Vec<serde_json::Value>,
}

type Key = (String, DecodingKey);

struct Known {
    keys: Vec<Key>,
    /// When Access gave them, and when it was last asked, which may have failed.
    fetched: i64,
    asked: i64,
}

thread_local! {
    /// Access's public keys, kept while this copy of the Worker lives.
    static KNOWN: RefCell<Known> = const { RefCell::new(Known { keys: Vec::new(), fetched: 0, asked: 0 }) };
}

/// `None` for anything but a token made for `/signin` less than two minutes ago.
pub async fn check(request: &Request, env: &Env) -> Result<Option<Checked>, Fault> {
    let audience = settings::access_audience(env);
    let just_made = |claims: &Claims, now| claims.until() >= now;
    let proven = proven(request, env, audience, just_made).await?;
    Ok(proven.map(|(claims, signed)| Checked {
        token: hash(signed),
        until: claims.until(),
        address: claims.email,
    }))
}

/// The address of whoever signed in for their own Claude, which is all that is known of them. The same token comes with
/// each message until it runs out, so it is good more than once and until the time that Access wrote into it. Whether
/// they are still a parent, and whether every parent said yes, is asked with each message (`household/claude.rs`).
pub async fn check_for_claude(request: &Request, env: &Env) -> Result<Option<String>, Fault> {
    let audience = settings::claude_audience(env);
    let proven = proven(request, env, audience, |_, _| true).await?;
    Ok(proven.map(|(claims, _)| claims.email))
}

/// What Access signed for this application, and the signed text. The signature comes last, so nonsense never makes us
/// ask Access for its keys.
async fn proven(
    request: &Request,
    env: &Env,
    audience: Option<String>,
    fits: impl Fn(&Claims, i64) -> bool,
) -> Result<Option<(Claims, String)>, Fault> {
    let (Some(issuer), Some(audience), Some(token)) = (
        settings::access_issuer(env),
        audience,
        request.headers().get("Cf-Access-Jwt-Assertion")?,
    ) else {
        return Ok(None);
    };
    // Nothing here is proven yet. It is only good for saying no, and for finding the key.
    let Ok(claimed) = insecure_decode::<Claims>(&token) else {
        return Ok(None);
    };
    let now_ms = now_ms();
    let now = now_ms / 1000;
    let fits = claimed.claims.fit(&issuer, &audience, now) && fits(&claimed.claims, now);
    let (true, Algorithm::RS256, Some(id)) = (fits, claimed.header.alg, claimed.header.kid) else {
        return Ok(None);
    };
    let Some(key) = key(&id, &issuer, now_ms).await? else {
        return Ok(None);
    };

    let mut wanted = Validation::new(Algorithm::RS256);
    wanted.set_required_spec_claims(&["exp", "iss", "aud"]); // `Claims` doesn't do without `iat`
    wanted.set_issuer(&[&issuer]);
    wanted.set_audience(&[&audience]);
    wanted.validate_nbf = true;
    wanted.leeway = SKEW_S.into();
    // The same text as above, so what fitted there is what is signed.
    let (Ok(proven), Some((signed, _))) = (
        decode::<Claims>(&token, &key, &wanted),
        token.rsplit_once('.'),
    ) else {
        return Ok(None);
    };
    Ok(Some((proven.claims, signed.to_owned())))
}

async fn key(id: &str, issuer: &str, now: i64) -> Result<Option<DecodingKey>, Fault> {
    // Access can take a key back, so an old one is as good as none, also when Access doesn't answer.
    let find = || {
        KNOWN.with_borrow(|known| {
            let (_, key) = known.keys.iter().find(|(kid, _)| kid == id)?;
            (now - known.fetched < KEEP_KEYS_MS).then(|| key.clone())
        })
    };
    let found = find();
    // An unknown id may be a new key, but made-up ids must not make us ask again each time, nor when
    // Access doesn't answer.
    let too_soon = KNOWN.with_borrow(|known| {
        let pause = match now - known.fetched < KEEP_KEYS_MS {
            true => ASK_AT_MOST_EVERY_MS,
            false => ASK_AGAIN_MS,
        };
        now - known.asked < pause
    });
    if found.is_some() || too_soon {
        return Ok(found);
    }
    KNOWN.with_borrow_mut(|known| known.asked = now);
    let keys = fetch_keys(issuer).await?;
    KNOWN.set(Known {
        keys,
        fetched: now,
        asked: now,
    });
    Ok(find())
}

async fn fetch_keys(issuer: &str) -> Result<Vec<Key>, Fault> {
    let mut init = RequestInit::new();
    init.with_method(Method::Get)
        .with_redirect(RequestRedirect::Manual);
    let asked = Request::new_with_init(&format!("{issuer}/cdn-cgi/access/certs"), &init)?;
    let limit = web_sys::AbortSignal::timeout_with_u32(PATIENCE_MS).into();
    let mut answer = Fetch::Request(asked).send_with_signal(&limit).await?;
    let body = match answer.status_code() {
        200 => read(answer.stream()?, LONGEST_KEYS).await?,
        _ => None,
    };
    let mut keys = Vec::new();
    for key in serde_json::from_slice::<Keys>(&body.unwrap_or_default())?.keys {
        // One of another kind must not shut out everybody whose token has ours, also not by having its ID.
        if let Ok(jwk) = serde_json::from_value::<Jwk>(key)
            && matches!(jwk.algorithm, AlgorithmParameters::RSA(_))
            && let Ok(key) = DecodingKey::from_jwk(&jwk)
            && let Some(id) = jwk.common.key_id
        {
            keys.push((id, key));
        }
    }
    Ok(keys)
}
