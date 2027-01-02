// Every operation of the contract, asked by everybody: nobody, each kind of caller of two families, and
// callers with less than they need. What is expected comes from the contract alone. A new operation is
// tested here as soon as it leaves the household's list of what isn't ready: local/things says what it
// can be asked with.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { after, test } from "node:test";
import { areas } from "../local/areas.mjs";
import { address } from "../local/things/displays.mjs";
import { SITE, each, signature, start } from "../local/world.mjs";
import { KINDS, SCOPES, notReady, operations, resolve } from "../local/contract.mjs";

// The two long tests below are shared out among several runtimes: each uses one core.
const worlds = await Promise.all(Array.from({ length: 4 }, () => start()));
const [world] = worlds;
after(() => Promise.all(worlds.map((world) => world.close())));
/** The part of `all` that this world asks. */
const part = (all, world) => all.filter((_, n) => n % worlds.length === worlds.indexOf(world));

/** What each area has to say about its operations. */
const bodies = Object.assign({}, ...areas.map((area) => area.bodies));
const refused = Object.assign({}, ...areas.map((area) => area.refused));
/** What belongs to the whole household and to no child, such as its TVs. */
const common = new Set(areas.flatMap((area) => area.common ?? []));

/** The names in the contract's paths that each area fills. The first family with everything tells. */
const fills = new Map();
/** The areas whose things this operation needs: they fill a name in its path, or have it in `bodies` or `refused`. */
const needed = ({ id, path }) => areas.filter((area) => area.bodies?.[id] || area.refused?.[id] || fills.get(area).some((name) => path.includes(`{${name}}`)));

/** A family with one of everything that these areas have, and callers of these kinds. */
async function family(name, kinds = KINDS, from = areas, where = world) {
  const home = await where.family({ name, adults: [[`${name} parent`, `${randomUUID()}@example.test`]], children: [`${name} one`, `${name} two`] });
  const [adult, display, ...all] = await Promise.all(["adult", "display", ...kinds].map((kind) => home.as(kind, { scopes: SCOPES })));
  home.callers = Object.fromEntries(all.map((caller) => [caller.kind, caller]));
  const [childId] = home.children;
  const made = await Promise.all(from.map((area) => area.make({ home, adult, display, childId })));
  from.forEach((area, n) => fills.set(area, Object.keys(made[n])));
  home.ids = Object.assign({ childId }, ...made);
  return home;
}

/** Asks for this operation, with the things of `home`. */
const ask = (operation, caller, home, { body, ...more } = {}) => {
  const path = operation.path.replace(/\{(\w+)\}/g, (_, name) => home.ids[operation.id]?.[name] ?? home.ids[name] ?? randomUUID());
  const query = operation.query.length ? `?${new URLSearchParams(operation.query.map(({ name, example, schema }) => [name, example ?? schema.example ?? "x"]))}` : "";
  const good = operation.example && (bodies[operation.id]?.(home.ids, operation.example) ?? operation.example);
  return caller.send(operation.method, `${path}${query}`, body ?? good, more);
};
const nobodyIn = (world) => ({ send: (method, path, body, more) => world.send(method, `/api${path}`, { ...more, body }) });
const nobody = nobodyIn(world);
const code = (answer) => answer.body?.error?.code;

const guarded = operations.filter((operation) => operation.actors.length > 0);

test("nobody gets past what the contract says, and nothing of another family is there", () => Promise.all(worlds.map(async (world) => {
  const [maple, harbor] = [await family("Maple", KINDS, areas, world), await family("Harbor", KINDS, areas, world)];
  const nobody = nobodyIn(world);
  const old = await maple.as("adult");
  await maple.pass(11 * 60); // a sign-in counts as recent for ten minutes
  maple.callers.adult = await maple.as("adult");
  const less = await Promise.all(["display", "service"].map((kind) => maple.as(kind)));
  const forOther = await Promise.all(KINDS.filter((kind) => !["adult", "phone"].includes(kind)).map((kind) => maple.as(kind, { scopes: SCOPES, children: [maple.children[1]] })));
  const before = await maple.everything();

  await each(part(guarded, world), async (operation) => {
    const expect = async (caller, status, why, more) => {
      const answer = await ask(operation, caller, maple, more);
      assert.deepEqual([answer.status, code(answer)], [status, why], `${operation.id} as ${caller.kind}: ${answer.text}`);
      assert.equal(answer.headers.get("Cache-Control"), "no-store");
      assert.equal(answer.headers.get("Access-Control-Allow-Origin"), null, "no other site may read an answer");
    };
    await expect(nobody, 401, "unauthorized");
    for (const kind of KINDS.filter((kind) => !operation.actors.includes(kind))) await expect(maple.callers[kind], 403, "forbidden");
    for (const caller of less.filter(({ kind }) => operation.actors.includes(kind))) {
      const needs = caller.kind === "display" ? operation.displayScopes : operation.scopes;
      if (needs.length > 0) await expect(caller, 403, "forbidden");
    }
    if (operation.recent && operation.actors.includes("adult")) await expect(old, 403, "reauthentication_required");
    if (operation.method !== "GET" && operation.actors.includes("adult")) {
      await expect(maple.callers.adult, 403, "cross_origin", { headers: { "Sec-Fetch-Site": "cross-site" } });
    }
    if (operation.child) {
      for (const caller of [...forOther, ...Object.values(harbor.callers)]) {
        if (operation.actors.includes(caller.kind)) await expect(caller, 404, "not_found");
      }
    }
    if (notReady.has(operation.id)) return;

    const ofChild = /childId/.test(JSON.stringify(operation.example ?? null));
    const names = operation.names.length > 0 || ofChild;
    if (ofChild || operation.names.some((name) => !common.has(name))) {
      for (const caller of forOther.filter(({ kind }) => operation.actors.includes(kind))) await expect(caller, 404, "not_found");
    }
    // Harbor's own callers, with the IDs of Maple's things.
    // This one signs out the parent whom the others are asking as, so it gets a family of its own.
    const others = operation.id === "logoutOthers" ? await family("Harbor", [], [], world) : harbor;
    for (const kind of operation.actors) {
      const caller = await others.as(kind, { scopes: SCOPES }); // some of these sign the caller out
      const answer = await ask(operation, caller, maple);
      assert.ok(!answer.text.includes("Maple"), `${operation.id} as ${kind} shows something of another family`);
      if (names) assert.equal(answer.status, 404, `${operation.id} as ${kind}: ${answer.text}`);
    }
  });
  assert.deepEqual(await maple.everything(), before, "a refused request changed something");
})));

test("whoever may do something can, and only within the limits", () => Promise.all(worlds.map(async (world) => {
  const shared = await family("Shared", KINDS, areas, world);
  const asked = guarded.flatMap((operation) => operation.actors.map((kind) => [operation, kind]));
  await each(part(asked, world), async ([operation, kind]) => {
    const what = `${operation.id} as ${kind}`;
    if (notReady.has(operation.id)) {
      const answer = await ask(operation, shared.callers[kind], shared);
      return assert.deepEqual([answer.status, code(answer)], [501, "not_ready"], what);
    }
    // Some of these end the caller's session or archive something, so only those who just read can share a family.
    const home = operation.method === "GET" ? shared : await family("Own", [kind], needed(operation), world);
    const caller = home.callers[kind];
    const wrong = overLimit(operation);
    if (wrong) {
      const answer = await ask(operation, caller, home, { body: wrong });
      assert.deepEqual([answer.status, code(answer)], [400, "invalid_request"], `${what}, over a limit: ${answer.text}`);
    }
    if (operation.command) {
      const answer = await ask(operation, caller, home, { key: "" });
      assert.deepEqual([answer.status, code(answer)], [400, "idempotency_key_required"], what);
    }
    const answer = await ask(operation, caller, home);
    const good = [refused[operation.id] ?? [200, 201, 204]].flat();
    const hint = home === shared || needed(operation).length > 0 ? "" : ". Its family had nothing in it. The area whose things it needs has to have it in `bodies`";
    assert.ok(good.includes(answer.status), `${what}: ${answer.status} ${answer.text}${hint}`);
  });
})));

/** The example with one value over its limit, or with one the contract doesn't have. */
function overLimit({ example, schema }) {
  if (!example) return undefined;
  for (const [name, value] of Object.entries(schema.properties ?? {})) {
    const limits = resolve(value);
    if (limits.maxLength) return { ...example, [name]: "x".repeat(limits.maxLength + 1) };
    if (limits.maximum !== undefined) return { ...example, [name]: limits.maximum + 1 };
  }
  return { ...example, surprise: true };
}

test("what is open to everybody gives nothing away", async () => {
  const open = operations.filter((operation) => operation.actors.length === 0);
  for (const operation of open) {
    const answer = await ask(operation, nobody, { ids: {} });
    const expected = notReady.has(operation.id) ? 501 : { logout: 204, phoneSignIn: 401, startDisplayPairing: 201, claimDisplayPairing: 404, pairDevice: 409 }[operation.id];
    assert.equal(answer.status, expected, `${operation.id}: ${answer.text}`);
  }
  for (const [method, path, status, why] of [
    ["GET", "/api/nothing", 404, "not_found"],
    ["DELETE", "/api/today", 405, "method_not_allowed"],
    ["GET", "/api/v1/anything", 410, "update_app"],
    ["GET", "/.well-known/anything", 404, "not_found"],
    ["POST", "/signin", 404, "not_found"],
  ]) {
    const answer = await world.send(method, path);
    assert.deepEqual([answer.status, code(answer)], [status, why], `${method} ${path}`);
  }
});

test("one network can't keep the Directory busy with made-up tokens, and nobody hears a 401 for it", async () => {
  const home = await world.family({ name: "Maple House", adults: [["Olive", "olive@example.test"]], children: ["Robin"] });
  const wall = await home.as("display", { scopes: ["today"] });
  const headers = { "CF-Connecting-IP": address() };
  const made = () => world.send("GET", "/api/today", { headers: { ...headers, Authorization: `Bearer ocp_${randomBytes(32).toString("base64url")}` } });
  // More than twice what is allowed: the count starts again with each minute, which can fall in between.
  const answers = await Promise.all(Array.from({ length: 700 }, made));
  const over = answers.filter((answer) => answer.status !== 401);
  assert.ok(over.length > 0);
  for (const answer of over) assert.deepEqual([answer.status, code(answer), answer.headers.get("Retry-After")], [429, "too_many_requests", "60"]);
  // A wall that has just come online there waits, and keeps its saved day. Elsewhere it gets in.
  const waits = await wall.send("GET", "/today", undefined, { headers });
  assert.ok([429, 200].includes(waits.status), waits.text); // 200 in a new minute
  assert.equal((await wall.get("/today")).status, 200);
});

test("another site's page changes nothing with a parent's cookie", async () => {
  const home = await family("Maple", []);
  const adult = await home.as("adult");
  const rename = (headers) => adult.post("/children", { name: "Finch" }, { headers });
  for (const headers of [{ "Sec-Fetch-Site": "same-site" }, { "Sec-Fetch-Site": "cross-site", Origin: SITE }, { Origin: "https://another.example" }, { Origin: "null" }, { Origin: `${SITE}.another.example` }]) {
    assert.equal(code(await rename(headers)), "cross_origin", JSON.stringify(headers));
  }
  for (const headers of [{}, { "Sec-Fetch-Site": "same-origin" }, { Origin: SITE }]) assert.equal((await rename(headers)).status, 201);
  assert.equal(code(await rename({ "Content-Type": "text/plain" })), "invalid_request", "a form can send this");
  assert.equal(code(await adult.post("/children", { name: "x".repeat(20_000) })), "too_large");
});

test("a device's signature is good once, for a minute, for what it signed", async () => {
  const home = await world.family({ name: "Signed", adults: [["Olive", "signed@example.test"]], children: ["Robin"] });
  const device = await home.as("device");
  const path = "/api/device/web-session";
  const send = (headers, body) => world.send("POST", path, { headers, body });
  // Whatever the operation says next, the signature was good.
  const good = signature(device.id, device.key, "POST", path, "{}");
  assert.notEqual((await send(good, "{}")).status, 401);
  assert.equal((await send(good, "{}")).status, 401, "the same again");
  const now = Math.floor(Date.now() / 1000);
  const other = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey;
  const bad = {
    "for another body": signature(device.id, device.key, "POST", path, '{"a":1}'),
    "for another path": signature(device.id, device.key, "POST", "/api/device/push", "{}"),
    "for another method": signature(device.id, device.key, "PUT", path, "{}"),
    "too old": signature(device.id, device.key, "POST", path, "{}", { timestamp: now - 70 }),
    "from later": signature(device.id, device.key, "POST", path, "{}", { timestamp: now + 70 }),
    "with another key": signature(device.id, other, "POST", path, "{}"),
    "of another device": { ...signature(device.id, device.key, "POST", path, "{}"), "X-OpenCozy-Device": randomUUID() },
    "with a short nonce": signature(device.id, device.key, "POST", path, "{}", { nonce: "short" }),
  };
  for (const [why, headers] of Object.entries(bad)) assert.equal((await send(headers, "{}")).status, 401, why);
});
