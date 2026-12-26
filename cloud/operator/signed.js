// How a program beside the app signs a call to one of the app's objects. `crates/worker/src/objects.rs` says what
// the signature is about, and checks it.

/** What goes into `X-Signed`. `key` is the secret OBJECT_KEY, `id` the object's own ID, `call` the text of the call. */
export async function signed(key, binding, id, call, at = Date.now()) {
  const secret = Uint8Array.from(atob(key), (one) => one.charCodeAt(0));
  const hmac = await crypto.subtle.importKey("raw", secret, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const text = new TextEncoder().encode(`OPENCOZY-OBJECT-V1\n${binding}\n${id}\n${at}\n${call}`);
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", hmac, text));
  return `${at}.${btoa(String.fromCharCode(...signature))}`;
}
