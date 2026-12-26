// Who is asking. Cloudflare Access stands in front of the operator's Worker and adds a signed token to every request
// that it lets through. That token is checked again here, so a wrong setting in Access lets nobody in, instead of
// everybody. The check itself is jose's: write no sign-in code here.
import { createRemoteJWKSet, jwtVerify } from "jose";

/** How long the Worker answers after it was deployed, and how old a sign-in can be. */
export const MINUTES = 30;

export const issuerOf = (team) => `https://${team}.cloudflareaccess.com`;

/** Access's public keys, kept while this copy of the Worker lives. jose asks for them again when it has to. */
let keys;

/** Whether this is the operator: that one address, in a token that Access made for this Worker and nothing else. */
export async function isOperator(request, { ACCESS_TEAM, OPERATOR_AUDIENCE, OPERATOR_EMAIL }) {
  const token = request.headers.get("Cf-Access-Jwt-Assertion");
  if (!token || !ACCESS_TEAM || !OPERATOR_AUDIENCE || !OPERATOR_EMAIL) return false;
  const issuer = issuerOf(ACCESS_TEAM);
  keys ??= createRemoteJWKSet(new URL(`${issuer}/cdn-cgi/access/certs`));
  try {
    const { payload } = await jwtVerify(token, keys, {
      algorithms: ["RS256"],
      issuer,
      audience: OPERATOR_AUDIENCE,
      requiredClaims: ["exp"],
      maxTokenAge: MINUTES * 60, // also when Access's session is set to a month. It demands `iat`
      clockTolerance: 5, // our clocks may differ a little
    });
    return [payload.aud].flat().length === 1 && plain(payload.email) === plain(OPERATOR_EMAIL);
  } catch {
    return false; // not such a token, or Access's keys can't be read
  }
}

/** Only A to Z change: other alphabets have letters whose small form is one of ours. */
const plain = (address) => address.replace(/[A-Z]/g, (letter) => letter.toLowerCase());
