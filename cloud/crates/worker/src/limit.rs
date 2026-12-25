//! How often somebody may try what is open to everybody. Cloudflare counts, for each network and
//! minute, near whoever asks, so nobody can keep our objects busy with it.
use crate::{
    door,
    fault::{Fault, refuse},
};
use worker::{Env, Request};

/// For guesses, for signing in, and for asking whether a code was entered. A waiting wall asks 20 times
/// a minute. Signing in needs no lower number: nobody guesses a token from Access or 32 random bytes.
pub async fn tries(request: &Request, env: &Env) -> Result<(), Fault> {
    let key = door::network(request, env)?;
    if env.rate_limiter("TRIES")?.limit(key).await?.success {
        return Ok(());
    }
    refuse(429, "too_many_requests", "Too many tries. Wait a minute.")
}
