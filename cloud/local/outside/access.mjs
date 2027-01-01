// Cloudflare Access, which stands in front of /signin and says whose address it is. The Worker has no
// development sign-in: it checks the same kind of token as ever, and asks here for the keys.
import { generateKeyPairSync, sign } from "node:crypto";

export const team = "made-up";
export const audience = "made-up-audience";
/** Of the application in front of /mcp, where a parent signs in for their own Claude. */
export const claudeAudience = "made-up-claude-audience";
export const address = `https://${team}.cloudflareaccess.com`;

export const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const ofAnotherKind = generateKeyPairSync("ec", { namedCurve: "P-256" }).publicKey;

/** How often the Worker has asked for the keys. */
export const asked = { times: 0 };

export async function answer({ url }) {
  if (url !== `${address}/cdn-cgi/access/certs`) return new Response(null, { status: 404 });
  asked.times++;
  // The first two aren't keys the Worker can use, and must not get in the way of the one that is.
  const keys = [{ kid: "two", kty: "EC" }, { ...ofAnotherKind.export({ format: "jwk" }), kid: "one" }, { ...publicKey.export({ format: "jwk" }), kid: "one", alg: "RS256" }];
  return Response.json({ keys });
}

const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");

/** A token as Access makes them. The rest is for making bad ones. */
export function token(email, { claims = {}, header = {}, key = privateKey } = {}) {
  const now = Math.floor(Date.now() / 1000);
  const good = { iss: address, aud: [audience], iat: now, nbf: now, exp: now + 3600, email, nonce: crypto.randomUUID() };
  const signed = `${part({ alg: "RS256", kid: "one", ...header })}.${part({ ...good, ...claims })}`;
  return `${signed}.${sign("sha256", signed, key).toString("base64url")}`;
}

/** The one that comes with each message from a parent's own Claude. */
export const claudeToken = (email, { claims, ...more } = {}) => token(email, { claims: { aud: [claudeAudience], ...claims }, ...more });

/** What Access answers for a page behind it to whoever shows no token that it takes. */
export const loginPage = () => Response.redirect(`${address}/cdn-cgi/access/login/operator.example.test`);
