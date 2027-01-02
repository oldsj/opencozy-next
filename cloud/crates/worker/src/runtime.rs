//! Calls the runtime has and the `worker` crate doesn't offer yet, and the time.
use base64ct::{Base64UrlUnpadded, Encoding};
use futures_util::{Stream, StreamExt};
use sha2::{Digest, Sha256};
use wasm_bindgen::prelude::*;

#[wasm_bindgen]
extern "C" {
    type RawStorage;
    #[wasm_bindgen(method, catch, js_name = transactionSync)]
    fn transaction_sync(
        this: &RawStorage,
        run: &mut dyn FnMut() -> Result<JsValue, JsValue>,
    ) -> Result<JsValue, JsValue>;

    type RawLimiter;
    #[wasm_bindgen(method, catch)]
    async fn limit(this: &RawLimiter, what: &js_sys::Object) -> Result<JsValue, JsValue>;
}

/// Counts one more for `key`, and says whether that is still allowed. The `worker` crate's own limiter goes by the
/// name of its JavaScript class, and workerd outside Cloudflare has another one. A missing limiter is an error, and
/// only a clear yes is one.
pub async fn within_limit(env: &worker::Env, limiter: &str, key: &str) -> Result<bool, JsValue> {
    let raw: RawLimiter = js_sys::Reflect::get(env, &limiter.into())?.unchecked_into();
    let counted = raw.limit(&object([("key", key.into())])?).await?;
    Ok(js_sys::Reflect::get(&counted, &"success".into())? == JsValue::TRUE)
}

/// Runs `work` as one step: when it returns an error, everything it wrote is undone.
pub fn transaction(
    storage: &worker::Storage,
    mut work: impl FnMut() -> worker::Result<()>,
) -> worker::Result<()> {
    let raw: &RawStorage = JsCast::unchecked_ref(AsRef::<JsValue>::as_ref(storage.as_raw()));
    raw.transaction_sync(&mut || work().map(|()| JsValue::UNDEFINED).map_err(JsValue::from))?;
    Ok(())
}

/// The runtime's own cryptography: far faster than the same thing in WebAssembly, but it has to be waited for.
pub fn subtle() -> Result<web_sys::SubtleCrypto, JsValue> {
    Ok(crypto()?.subtle())
}

fn crypto() -> Result<web_sys::Crypto, JsValue> {
    let scope: web_sys::WorkerGlobalScope = js_sys::global().unchecked_into();
    scope.crypto()
}

pub fn random<const N: usize>() -> Result<[u8; N], JsValue> {
    let mut bytes = [0; N];
    crypto()?.get_random_values_with_u8_array(&mut bytes)?;
    Ok(bytes)
}

/// SHA-256, as 43 characters.
pub fn hash(text: impl AsRef<[u8]>) -> String {
    Base64UrlUnpadded::encode_string(&Sha256::digest(text))
}

#[expect(
    clippy::disallowed_methods,
    reason = "the one place that asks for the time"
)]
pub fn now_ms() -> i64 {
    i64::try_from(worker::Date::now().as_millis()).unwrap_or(i64::MAX)
}

/// Reads all of a body, or `None` when it is longer than `max`.
pub async fn read(
    mut body: impl Stream<Item = worker::Result<Vec<u8>>> + Unpin,
    max: usize,
) -> worker::Result<Option<Vec<u8>>> {
    let mut all = Vec::new();
    while let Some(piece) = body.next().await {
        all.extend(piece?);
        if all.len() > max {
            return Ok(None); // dropping the body closes the connection
        }
    }
    Ok(Some(all))
}

/// A JavaScript object, for the settings those calls take.
pub fn object<const N: usize>(fields: [(&str, JsValue); N]) -> Result<js_sys::Object, JsValue> {
    let object = js_sys::Object::new();
    for (name, value) in fields {
        js_sys::Reflect::set(&object, &name.into(), &value)?;
    }
    Ok(object)
}
