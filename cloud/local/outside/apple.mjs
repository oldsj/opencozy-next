// Apple's push service. It checks what Apple checks and keeps what was sent; nothing goes further.
import { createPublicKey, generateKeyPairSync, verify } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

export const address = ["https://api.push.apple.com", "https://api.sandbox.push.apple.com"];

const { privateKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
export const key = privateKey.export({ type: "pkcs8", format: "pem" });
export const vars = { APNS_KEY_ID: "MADEUPKEY1", APNS_TEAM_ID: "MADEUPTEAM", APNS_TOPIC: "test.example.opencozy" };

/** Every notification that Apple took: `{ to, sandbox, type, replaces, until, payload }`. */
export const sent = [];
/** The token of each request, also when the answer was no. */
export const asked = [];
/** What it answers for a token instead: `[status, reason]`. */
export const instead = new Map();

export async function answer(request) {
  const { host, pathname } = new URL(request.url);
  const header = (name) => request.headers.get(name);
  const refuse = (status, reason) => Response.json({ reason }, { status });
  const to = /^\/3\/device\/([0-9a-f]{64,200})$/.exec(pathname)?.[1];
  asked.push(to);
  if (!to) return refuse(400, "BadDeviceToken");
  if (!ours(header("authorization"))) return refuse(403, "InvalidProviderToken");
  if (header("apns-topic") !== vars.APNS_TOPIC) return refuse(400, "TopicDisallowed");
  const payload = await request.json();
  const [type, priority, replaces] = ["apns-push-type", "apns-priority", "apns-collapse-id"].map(header);
  const silent = payload.aps["content-available"] === 1 && !payload.aps.alert && !payload.aps.sound && payload.aps.badge === undefined;
  if (type !== (silent ? "background" : "alert") || priority !== (silent ? "5" : "10")) return refuse(400, "InvalidPushType");
  if (Buffer.byteLength(replaces ?? "") > 64) return refuse(400, "BadCollapseId");
  if (instead.has(to)) return refuse(...instead.get(to));
  sent.push({ to, sandbox: host.includes("sandbox"), type, replaces, until: Number(header("apns-expiration")), payload });
  return new Response(null, { status: 200 });
}

function ours(authorization) {
  const [header, claims, signature] = /^bearer (\S+)$/.exec(authorization)?.[1].split(".") ?? [];
  if (!signature) return false;
  const read = (part) => JSON.parse(Buffer.from(part, "base64url"));
  const age = Date.now() / 1000 - read(claims).iat;
  const known = read(header).kid === vars.APNS_KEY_ID && read(claims).iss === vars.APNS_TEAM_ID;
  const from = { key: createPublicKey(key), dsaEncoding: "ieee-p1363" };
  return known && age > -5 && age < 3600 && verify("sha256", `${header}.${claims}`, from, Buffer.from(signature, "base64url"));
}

/** Waits until this many have come for this token, and gives them. */
export async function to(token, count = 1) {
  for (const end = Date.now() + 10_000; ; await wait(20)) {
    const mine = sent.filter((one) => one.to === token);
    if (mine.length >= count) return mine;
    if (Date.now() > end) throw new Error(`Only ${mine.length} of ${count} notifications came`);
  }
}
