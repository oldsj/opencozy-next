// Children's devices: a code lets one in, once, and whoever takes a device away takes its page away too.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { after, test } from "node:test";
import * as apple from "../local/outside/apple.mjs";
import { caller, point, start } from "../local/world.mjs";
import { address } from "../local/things/displays.mjs";

const world = await start();
after(() => world.close());
const code = (answer) => answer.body?.error?.code;
const newKey = () => generateKeyPairSync("ec", { namedCurve: "P-256" });

async function family() {
  const home = await world.family({ name: "Maple House", adults: [["Olive", `${crypto.randomUUID()}@example.test`]], children: ["Robin", "Wren"] });
  const [robin, wren] = home.children;
  const adult = await home.as("adult");
  return { home, robin, wren, adult, offer: (childId = robin) => adult.made("/devices/pairings", { childId }) };
}

/** What the app sends for a code or a token. `signer` is for a proof with somebody else's key. */
function pair(secret, { key = newKey(), signer = key, headers = { "CF-Connecting-IP": address() } } = {}) {
  const publicKey = Buffer.from(point(key.publicKey), "base64url").toString("base64");
  const text = ["OPENCOZY-PAIR-V1", Object.values(secret)[0], publicKey].join("\n");
  const proof = sign("sha256", Buffer.from(text), { key: signer.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
  return world.send("POST", "/api/device/pair", { headers, body: { ...secret, publicKey, proof, platform: "ios", name: "Robin's iPad" } });
}
const unavailable = async (answer, why) => assert.deepEqual([(await answer).status, code(await answer)], [409, "pairing_unavailable"], why);

/** Opens a link as the app's web view does: where it leads, and the page behind it. */
async function open({ url }, headers) {
  const answer = await world.send("GET", url, { headers });
  assert.equal(answer.status, 303);
  const cookies = answer.headers.getSetCookie();
  const secret = cookies[0]?.match(/^__Host-device=([\w-]{43}); Path=\/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax$/)?.[1];
  return { to: answer.headers.get("Location"), cookies, page: secret && caller(world, { kind: "device-web", secret }) };
}

test("a code or its QR code pairs one device, once, and only for five minutes", async () => {
  const { home, robin, adult, offer } = await family();
  const first = await offer();
  assert.match(first.code, /^[A-Z2-9]{4}-[A-Z2-9]{4}$/);
  assert.equal(first.qrPayload, `opencozy-pair:v1?origin=https%3A%2F%2Fopencozy.example.test&token=${first.token}`);
  assert.ok(first.qrModules.length > 20 && first.qrModules.every((row) => row.length === first.qrModules.length));

  const key = newKey();
  await unavailable(pair({ code: first.code }, { key, signer: newKey() }), "a proof with another key, which doesn't use the code up");
  const paired = await pair({ code: ` ${first.code.toLowerCase().replace("-", "")}` }, { key });
  assert.equal(paired.status, 201, paired.text);
  const { device, household } = paired.body;
  assert.deepEqual([device.child.id, device.name, household.name], [robin, "Robin's iPad", "Maple House"]);
  const ipad = caller(world, { id: device.id, kind: "device", key: key.privateKey, clock: () => Math.floor(Date.now() / 1000) });
  assert.equal((await ipad.get("/device")).body.device.id, device.id);
  assert.deepEqual((await adult.get("/devices")).body.devices.map(({ id }) => id), [device.id]);

  await unavailable(pair({ code: first.code }), "the same code again");
  await unavailable(pair({ token: first.token }), "the token that came with it");
  const second = await offer();
  await unavailable(pair({ token: second.token }, { key }), "a key that is paired already");
  const both = await Promise.all([pair({ token: second.token }), pair({ code: second.code })]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [201, 409], "two devices at once");

  const [late, orphan] = [await offer(), await offer()];
  const { version } = (await adult.get(`/children/${robin}`)).body;
  const archive = (archived, expectedVersion) => adult.send("PATCH", `/children/${robin}`, { name: "Robin", archived, expectedVersion });
  assert.equal((await archive(true, version)).status, 200);
  await unavailable(pair({ code: orphan.code }), "its child is archived");
  assert.equal((await archive(false, version + 1)).status, 200);
  await home.pass(5 * 60);
  await unavailable(pair({ code: late.code }), "too late");
});

test("a removed parent's offers end, and what they made goes too when the other one says so", async () => {
  const { home, robin, adult: olive } = await family();
  const removed = async (name, query, before) => {
    const { id } = await olive.made("/adults", { name, email: `${crypto.randomUUID()}@example.test` });
    const them = await home.as("adult", { adult: id });
    const key = caller(world, { kind: "service", secret: (await them.made("/credentials", { kind: "service", name: "House", scopes: ["children:read"], allChildren: true })).secret });
    const [used, open] = [await them.made("/devices/pairings", { childId: robin }), await them.made("/devices/pairings", { childId: robin })];
    assert.equal((await pair({ code: used.code })).body.device.madeBy.name, name);
    const link = await them.made("/calendars", { name, url: `https://calendar.example.test/${id}.ics`, color: "sky", showOnDisplay: true });
    assert.equal(link.madeBy.name, name);
    assert.equal((await olive.send("DELETE", `/adults/${id}${query}`)).status, 204);
    await unavailable(pair({ code: open.code }), "the code");
    await unavailable(pair({ token: open.token }), "the token");
    assert.equal((await key.get("/children")).status, before);
  };
  const made = async () => [(await olive.get("/devices")).body.devices, (await olive.get("/credentials")).body.items, (await olive.get("/calendars")).body.calendars].flat().map(({ madeBy }) => madeBy.name);
  await removed("Ash", "", 200);
  await removed("Fern", "?withMade=true", 401);
  assert.deepEqual(await made(), ["Ash", "Ash", "Ash"], "a device, a key and a calendar link, and none of Fern's");
});

test("a link opens the child's page once, within a minute, and the page is theirs for a day", async () => {
  const { home, robin, adult } = await family();
  const ipad = await home.as("device");
  const link = () => ipad.made("/device/web-session", {});
  const parent = await home.as("adult");

  const one = await link();
  assert.equal((await open(one, { "Sec-Fetch-Site": "cross-site" })).to, "/device/expired", "from another site");
  const { to, cookies, page } = await open(one, { Cookie: `__Host-session=${parent.secret}` });
  assert.equal(to, "/kid");
  assert.deepEqual(cookies.slice(1).map((cookie) => cookie.split(" Path")[0]), ["__Host-session=;", "__Host-display=;"]);
  assert.equal((await parent.get("/auth/me")).status, 401, "the parent who was signed in there");
  assert.equal((await adult.get("/auth/me")).status, 200, "and nobody else");
  assert.equal((await page.get("/device/session")).body.child.id, robin);
  assert.equal((await open(one)).to, "/device/expired", "the same link again");

  const late = await link();
  await home.pass(60);
  assert.equal((await open(late)).to, "/device/expired");
  await home.pass(24 * 60 * 60 - 3 * 60);
  assert.equal((await page.get("/device/session")).status, 200);
  await home.pass(2 * 60);
  assert.equal((await page.get("/device/session")).status, 401);
});

test("a device that is removed, or given to another child, takes its page with it", async () => {
  const { home, robin, wren, adult } = await family();
  const ipad = await home.as("device");
  const visit = async () => (await open(await ipad.made("/device/web-session", {}))).page;
  const statuses = async (page) => [(await ipad.get("/device")).status, (await page.get("/device/session")).status];
  const give = (childId) => adult.send("PATCH", `/devices/${ipad.id}`, { childId });

  let page = await visit();
  assert.equal((await give(wren)).body.child.id, wren);
  assert.deepEqual(await statuses(page), [200, 401]);
  page = await visit();
  assert.equal((await page.get("/device/session")).body.child.id, wren);

  const { version } = (await adult.get(`/children/${wren}`)).body;
  await adult.send("PATCH", `/children/${wren}`, { name: "Wren", archived: true, expectedVersion: version });
  assert.deepEqual(await statuses(page), [401, 401], "its child is archived");
  assert.equal((await adult.get("/devices")).body.devices[0].child, null);
  assert.equal(code(await give(wren)), "no_such_child");
  await give(robin);
  page = await visit();
  assert.deepEqual(await statuses(page), [200, 200]);

  const link = await ipad.made("/device/web-session", {});
  assert.equal((await adult.send("DELETE", `/devices/${ipad.id}`)).status, 204);
  assert.deepEqual(await statuses(page), [401, 401]);
  assert.equal((await open(link)).to, "/device/expired");
});

test("nobody can try many codes", async () => {
  const headers = { "CF-Connecting-IP": address() };
  // More than twice the limit, which counts by the minute: a new one may begin in between.
  const tries = await Promise.all(Array.from({ length: 200 }, () => pair({ code: "ZZZZ-ZZZZ" }, { headers })));
  assert.ok(tries.some(({ status }) => status === 429));
});

test("parents hear once that a device is silent, and again only after it was back", async () => {
  const { home, adult, robin } = await family();
  const [ipad, gone] = [await home.as("device"), await home.as("device")];
  const phone = randomBytes(32).toString("hex");
  await (await home.as("phone")).send("PUT", "/phone/session/push", { token: phone, environment: "production" });
  await adult.send("DELETE", `/devices/${gone.id}`);
  const DAY = 24 * 60 * 60;
  /** Lets days go by, and gives what parents were told by then. */
  const told = async (days) => {
    await home.pass(days * DAY + 60);
    const due = "SELECT json_quote(key) AS json FROM job WHERE kind = 'send_push' OR (kind = 'device_silent' AND due <= unixepoch() + (SELECT seconds FROM clock))";
    for (const end = Date.now() + 10_000; (await home.rows(due)).length > 0; ) assert.ok(Date.now() < end, "the household still has to look");
    return apple.sent.filter(({ to, replaces }) => to === phone && replaces.startsWith("device/")).map(({ replaces }) => replaces);
  };

  assert.deepEqual(await told(2), []);
  await ipad.get("/device");
  assert.deepEqual(await told(2), [], "it asked two days ago");
  assert.deepEqual(await told(1), [`device/${ipad.id}`]);
  assert.equal((await told(4)).length, 1, "still silent");
  await ipad.get(`/children/${robin}/screen-time`);
  assert.equal((await told(1)).length, 1, "it is back");
  assert.equal((await told(3)).length, 2, "and silent again");
});
