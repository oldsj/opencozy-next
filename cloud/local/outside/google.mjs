// Google, as far as somebody who only reads calendars knows it. It checks what Google checks.
import { createHash, randomUUID } from "node:crypto";

export const address = ["https://oauth2.googleapis.com", "https://www.googleapis.com"];
export const vars = { GOOGLE_CLIENT_ID: "made-up.apps.googleusercontent.com" };
export const secret = "made-up-google-secret";
const SCOPE = "https://www.googleapis.com/auth/calendar.readonly";

/** Accounts by address: their calendars, each `{ id, summary, primary, events }`. */
export const accounts = new Map();
/** The accounts that said yes to us, by the token that opens them. Without one it opens nothing any more. */
export const allowed = new Map();
/** Every path that was asked for, and whether Google is there at all. */
export const asked = [];
export const now = { away: false };
const codes = new Map();
const opened = new Map();

/** Somebody with one calendar of their own and one they share with everybody. */
export function account(email, own = []) {
  const shared = { id: "maple@group.calendar.example.test", summary: "Family", events: [] };
  accounts.set(email, [shared, { id: email, summary: email, primary: true, events: own }]);
  return accounts.get(email);
}

/** What happens on Google's page: the parent picks an account and says yes. This is where their browser goes then. */
export function consent(page, email, { scope = `openid email ${SCOPE}`, error } = {}) {
  const { origin, pathname, searchParams } = new URL(page);
  const wants = Object.fromEntries(searchParams);
  if (origin + pathname !== "https://accounts.google.com/o/oauth2/v2/auth") throw new Error("not Google's page");
  if (wants.client_id !== vars.GOOGLE_CLIENT_ID || wants.response_type !== "code") throw new Error("Google doesn't know this client");
  if (wants.scope !== `${SCOPE} openid email` || wants.access_type !== "offline" || wants.prompt !== "consent") throw new Error("not what we ask for");
  if (wants.code_challenge_method !== "S256") throw new Error("the code could be used by others");
  const back = new URL(wants.redirect_uri);
  back.searchParams.set("state", wants.state);
  if (error) {
    back.searchParams.set("error", error);
    return back;
  }
  if (!accounts.has(email)) account(email);
  const code = `4/${randomUUID()}`;
  codes.set(code, { email, scope, back: wants.redirect_uri, challenge: wants.code_challenge });
  back.searchParams.set("code", code);
  return back;
}

const no = (status, body) => Response.json(body, { status });
const jwt = (claims) => ["{}", JSON.stringify(claims), "signature"].map((part) => Buffer.from(part).toString("base64url")).join(".");

export async function answer(request) {
  const { host, pathname, searchParams } = new URL(request.url);
  asked.push(pathname);
  if (now.away) return no(503, { error: "backend_error" });
  if (host === "oauth2.googleapis.com") {
    const form = Object.fromEntries(new URLSearchParams(await request.text()));
    return pathname === "/revoke" ? revoke(form) : token(form);
  }
  const email = opened.get(/^Bearer (.+)$/.exec(request.headers.get("authorization"))?.[1]);
  if (!email) return no(401, { error: { code: 401 } });
  const calendars = accounts.get(email);
  if (pathname === "/calendar/v3/users/me/calendarList") {
    return Response.json({ items: calendars.map(({ id, summary, primary }) => ({ id, summary, primary })) });
  }
  const id = /^\/calendar\/v3\/calendars\/([^/]+)\/events$/.exec(pathname)?.[1];
  const calendar = calendars.find((one) => one.id === decodeURIComponent(id ?? ""));
  if (!calendar || searchParams.get("singleEvents") !== "true") return no(404, { error: { code: 404 } });
  // Nothing is asked about the guests: Google answers with one, whose calendar it is.
  if (searchParams.get("maxAttendees") !== "1" || !searchParams.get("fields").includes("attendees(self,responseStatus)")) return no(400, {});
  const invited = ({ attendees, ...event }) => ({ ...event, attendees: attendees?.filter((one) => one.self) });
  const [from, to] = ["timeMin", "timeMax"].map((name) => Date.parse(searchParams.get(name)));
  const at = ({ date, dateTime }) => Date.parse(date ?? dateTime);
  return Response.json({ items: calendar.events.filter(({ start, end }) => !start || (at(end) > from && at(start) < to)).map(invited) });
}

function token(form) {
  if (form.client_id !== vars.GOOGLE_CLIENT_ID || form.client_secret !== secret) return no(401, { error: "invalid_client" });
  const access_token = `ya29.${randomUUID()}`;
  if (form.grant_type === "refresh_token") {
    if (!allowed.has(form.refresh_token)) return no(400, { error: "invalid_grant" });
    opened.set(access_token, allowed.get(form.refresh_token));
    return Response.json({ access_token, expires_in: 3599, scope: SCOPE, token_type: "Bearer" });
  }
  const code = codes.get(form.code);
  codes.delete(form.code);
  const proof = createHash("sha256").update(form.code_verifier ?? "").digest("base64url");
  if (form.grant_type !== "authorization_code" || !code || proof !== code.challenge || form.redirect_uri !== code.back) return no(400, { error: "invalid_grant" });
  const refresh_token = `1//${randomUUID()}`;
  allowed.set(refresh_token, code.email);
  const id_token = jwt({ sub: createHash("sha256").update(code.email).digest("hex").slice(0, 21), email: code.email });
  return Response.json({ access_token, refresh_token, id_token, scope: code.scope, expires_in: 3599, token_type: "Bearer" });
}

/** Everything that the account allowed us is over, not only this token. */
function revoke({ token }) {
  const email = allowed.get(token);
  if (!email) return no(400, { error: "invalid_token" });
  for (const [one, of] of allowed) if (of === email) allowed.delete(one);
  return Response.json({});
}
