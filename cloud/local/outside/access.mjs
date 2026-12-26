// Cloudflare Access, which stands in front of /signin and says whose address it is. The Worker has no
// development sign-in: it checks the same kind of token as ever, and asks here for the keys.
import { generateKeyPairSync, sign } from "node:crypto";

export const team = "made-up";
export const audience = "made-up-audience";
export const address = `https://${team}.cloudflareaccess.com`;

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });

export async function answer({ url }) {
  if (url !== `${address}/cdn-cgi/access/certs`) return new Response(null, { status: 404 });
  // The first isn't a key the Worker can use, and must not get in the way of the one that is.
  return Response.json({ keys: [{ kid: "two", kty: "EC" }, { ...publicKey.export({ format: "jwk" }), kid: "one", alg: "RS256" }] });
}

const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A token as Access makes them. The rest is for making bad ones. */
export function token(email, { claims = {}, header = {}, key = privateKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const good = { iss: address, aud: [audience], iat: now, nbf: now, exp: now + 3600, email, nonce: crypto.randomUUID() };
  const signed = `${part({ alg: "RS256", kid: "one", ...header })}.${part({ ...good, ...claims })}`;
  return `${signed}.${sign("sha256", signed, key).toString("base64url")}`;
}

/** What Access answers for a page behind it to whoever shows no token that it takes. */
export const loginPage = () => Response.redirect(`${address}/cdn-cgi/access/login/operator.example.test`);
