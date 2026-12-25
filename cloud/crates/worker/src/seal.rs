//! Encryption for what opens other doors and must not be readable in the database: calendar links,
//! push addresses. And for backups, which leave it.
//!
//! The Worker's key, the secret `SEAL_KEY`, makes a key of its own for each purpose in each household. Every
//! value is sealed for one place, such as its row, and opens only there. A household keeps its ID
//! when a backup is restored, so what is sealed in it still opens then.
#![allow(dead_code, reason = "the areas with something to seal come one by one")]
use crate::{
    fault::{Fault, must, refuse},
    runtime, settings,
};
use base64ct::{Base64UrlUnpadded, Encoding};
use chacha20poly1305::{
    KeyInit, XChaCha20Poly1305, XNonce,
    aead::{Aead, Payload},
};
use hmac::{Hmac, Mac};
use serde_json::json;
use sha2::Sha256;
use std::panic::Location;
use uuid::Uuid;
use worker::Env;

/// The first byte of everything sealed: how it was done. Another way, or a new key, gets the next one.
const HOW: u8 = 1;
/// Long enough to be random each time, however many there are.
const NONCE: usize = 24;

/// Works at once, without waiting, so a handler can seal in the middle of a change.
pub struct Seal(XChaCha20Poly1305);

impl Seal {
    /// `purpose` is a fixed word of the area, such as `push`: what is sealed for one opens for no other.
    pub fn new(env: &Env, household: Uuid, purpose: &'static str) -> Result<Self, Fault> {
        let Some(key) = settings::seal_key(env) else {
            return refuse(503, "not_set_up", "This isn't set up yet.");
        };
        let mut mac = must(<Hmac<Sha256> as KeyInit>::new_from_slice(&key).ok())?;
        mac.update(json!([purpose, household]).to_string().as_bytes());
        let key = mac.finalize().into_bytes();
        Ok(Self(XChaCha20Poly1305::new(&key)))
    }

    /// `place` says where it will be, such as the row's ID. It isn't secret.
    pub fn close(&self, place: &str, plain: &[u8]) -> Result<Vec<u8>, Fault> {
        let nonce = runtime::random::<NONCE>()?;
        let payload = Payload {
            msg: plain,
            aad: place.as_bytes(),
        };
        let sealed = must(self.0.encrypt(&XNonce::from(nonce), payload).ok())?;
        Ok([&[HOW], nonce.as_slice(), &sealed].concat())
    }

    /// Fails for another key, household, purpose or place, and when a single bit changed.
    #[track_caller]
    pub fn open(&self, place: &str, all: &[u8]) -> Result<Vec<u8>, Fault> {
        let plain = || {
            let sealed = all.strip_prefix(&[HOW])?;
            let (nonce, msg) = sealed.split_first_chunk::<NONCE>()?;
            let aad = place.as_bytes();
            let payload = Payload { msg, aad };
            self.0.decrypt(&XNonce::from(*nonce), payload).ok()
        };
        plain().ok_or_else(|| Fault::broken(Location::caller()))
    }

    /// The same for text, as text: for a column.
    pub fn close_text(&self, place: &str, plain: &str) -> Result<String, Fault> {
        let sealed = self.close(place, plain.as_bytes())?;
        Ok(Base64UrlUnpadded::encode_string(&sealed))
    }

    #[track_caller]
    pub fn open_text(&self, place: &str, sealed: &str) -> Result<String, Fault> {
        let sealed = Base64UrlUnpadded::decode_vec(sealed).unwrap_or_default();
        must(String::from_utf8(self.open(place, &sealed)?).ok())
    }
}

/// The place of one piece of something large, sealed piece by piece. With it a piece can't be left out,
/// swapped or taken from another file, and the end can't be cut off: only the last piece says that it is.
pub fn piece(of: &str, number: usize, last: bool) -> String {
    json!([of, number, last]).to_string()
}
