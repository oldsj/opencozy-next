// Wall screens: how one is let in, and that it is out at once.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { start } from "../local/world.mjs";
import { address } from "../local/things/displays.mjs";

const world = await start();
after(() => world.close());
const code = (answer) => answer.body?.error?.code;
const cookieOf = (answer) => answer.headers.get("Set-Cookie")?.split(";")[0];

/** A new screen, somewhere. */
async function wall() {
  const headers = { "CF-Connecting-IP": address() };
  const started = await world.send("POST", "/api/display/pairings", { headers });
  const waiting = cookieOf(started);
  return { code: started.body.code, waiting, claim: () => world.send("POST", "/api/display/pairings/claim", { headers: { ...headers, Cookie: waiting } }) };
}
const family = (name) => world.family({ name, adults: [["Olive", `${crypto.randomUUID()}@example.test`]], children: ["Robin"] });

test("a wall gets in with a parent's yes, may do what it was given, and is out at once", async () => {
  const home = await family("Maple House");
  const adult = await home.as("adult");
  const screen = await wall();
  assert.equal((await screen.claim()).status, 202);
  // What it holds while it waits opens nothing, in its own place or as the wall's.
  const asWall = { Cookie: screen.waiting.replace("__Host-display-pairing", "__Host-display") };
  assert.equal((await world.send("GET", "/api/today", { headers: asWall })).status, 401);
  assert.equal(code(await adult.post("/displays", { code: "ZZZZZZ", name: "Kitchen", scopes: ["today"] })), "no_such_code");

  const typed = ` ${screen.code.slice(0, 3).toLowerCase()}-${screen.code.slice(3)}`;
  const paired = await adult.made("/displays", { code: typed, name: "Kitchen", scopes: ["meals"] });
  assert.deepEqual(paired.scopes, ["today", "meals"]);
  assert.equal(code(await adult.post("/displays", { code: screen.code, name: "Again", scopes: ["today"] })), "no_such_code", "a code works once");

  const claimed = await screen.claim();
  assert.deepEqual([claimed.status, claimed.body], [200, paired]);
  assert.match(claimed.headers.get("Set-Cookie"), /^__Host-display=[\w-]{43}; Path=\/; Max-Age=34560000; HttpOnly; Secure; SameSite=Lax$/);
  const headers = { Cookie: cookieOf(claimed) };
  const get = (path) => world.send("GET", `/api${path}`, { headers });
  assert.deepEqual((await get("/display/session")).body, { scopes: ["today", "meals"] });
  assert.equal((await get("/today")).status, 200);
  for (const path of ["/home/tiles", "/displays", "/inbox"]) assert.equal((await get(path)).status, 403, path);

  assert.equal((await adult.send("DELETE", `/displays/${paired.id}`)).status, 204);
  assert.equal((await get("/today")).status, 401);
  assert.equal((await screen.claim()).status, 404, "its old cookie doesn't bring it back");
  assert.equal(code(await adult.post("/displays", { code: screen.code, name: "Again", scopes: ["today"] })), "no_such_code");
});

test("a view shows no wall more than it may see, and is gone from the walls when it is removed", async () => {
  const home = await family("Maple House");
  const adult = await home.as("adult");
  const wall = await home.as("display", { scopes: ["today", "meals"] });
  const cards = ["tvs", "meals", "today", "home"].map((kind) => ({ kind, size: "half" }));
  const { id: viewId } = await adult.made("/views", { name: "Kitchen", cards });
  const shows = async () => (await wall.get("/display/session")).body.cards;
  assert.equal(await shows(), undefined);
  assert.equal((await adult.send("PUT", `/displays/${wall.id}/view`, { viewId })).body.viewId, viewId);
  assert.deepEqual(await shows(), [cards[1], cards[2]]);
  await adult.send("PUT", `/views/${viewId}`, { name: "Kitchen", cards: [cards[0]], expectedVersion: 1 });
  assert.deepEqual(await shows(), []);
  assert.equal((await wall.get("/tvs/display")).status, 403);

  assert.equal((await adult.send("DELETE", `/views/${viewId}`)).status, 204);
  assert.equal(await shows(), undefined);
  assert.equal((await adult.get("/displays")).body[0].viewId, undefined);
});

test("a code entered by two families at once lets the wall into one of them", async () => {
  const homes = await Promise.all([family("Maple House"), family("Harbor House")]);
  const adults = await Promise.all(homes.map((home) => home.as("adult")));
  const screen = await wall();
  await Promise.all(adults.map((adult) => adult.post("/displays", { code: screen.code, name: "Kitchen", scopes: ["today"] })));
  const claimed = await screen.claim();
  assert.equal(claimed.status, 200);
  const own = (await Promise.all(adults.map((adult) => adult.get("/displays")))).map(({ body }) => body.some(({ id }) => id === claimed.body.id));
  assert.equal(own.filter(Boolean).length, 1);
});

test("nobody can try many codes, or fill up the list of waiting walls", async () => {
  const headers = { "CF-Connecting-IP": address() };
  const start = () => world.send("POST", "/api/display/pairings", { headers });
  for (let n = 0; n < 20; n++) assert.equal((await start()).status, 201);
  assert.equal(code(await start()), "pairing_busy");
  const adult = await (await family("Maple House")).as("adult");
  const answers = await Promise.all(Array.from({ length: 100 }, () => adult.post("/displays", { code: "ZZZZZZ", name: "x", scopes: ["today"] }, { headers })));
  assert.ok(answers.some((answer) => answer.status === 429 && answer.headers.get("Retry-After") === "60"));
});
