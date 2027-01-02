//! How often somebody may try what is open to everybody, and fetch what is large. Cloudflare counts, for each
//! network or key and minute, near whoever asks, so nobody can keep our objects busy with it.
use crate::{
    door,
    fault::{Fault, refuse},
    runtime,
};
use worker::{Env, Request};

/// For guesses, for signing in, and for asking whether a code was entered. A waiting wall asks 20 times
/// a minute. Signing in needs no lower number: nobody guesses a token from Access or 32 random bytes.
pub async fn tries(request: &Request, env: &Env) -> Result<(), Fault> {
    count("TRIES", door::network(request, env)?, env).await
}

/// For doors that the Worker doesn't remember, so that made-up tokens don't keep the Directory busy.
/// Over the limit good ones are refused too, and never with a 401: a wall would forget its saved day.
pub async fn doors(request: &Request, env: &Env) -> Result<(), Fault> {
    count("DOORS", door::network(request, env)?, env).await
}

/// For the copies that the house fetches once a night, so that a mistake in its program doesn't fetch them without end.
pub async fn copies(door: &str, env: &Env) -> Result<(), Fault> {
    count("COPIES", door.to_owned(), env).await
}

async fn count(limiter: &str, key: String, env: &Env) -> Result<(), Fault> {
    if runtime::within_limit(env, limiter, &key).await? {
        return Ok(());
    }
    refuse(429, "too_many_requests", "Too many tries. Wait a minute.")
}
