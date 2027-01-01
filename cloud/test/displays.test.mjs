// Wall screens: how one is let in, and that it is out at once.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import * as apple from "../local/outside/apple.mjs";
import { caller, start } from "../local/world.mjs";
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
  return { code: started.body.code, waiting, claim: (beside = "") => world.send("POST", "/api/display/pairings/claim", { headers: { ...headers, Cookie: `${waiting}; ${beside}` } }) };
}
const family = (name, parents = ["Olive"], children = ["Robin"]) => world.family({ name, adults: parents.map((parent) => [parent, `${crypto.randomUUID()}@example.test`]), children });
/** A wall that this parent has paired: who it is, and what it shows. */
async function paired(adult, more) {
  const screen = await wall();
  const { id } = await adult.made("/displays", { code: screen.code, name: "Desk", scopes: ["today"], ...more });
  const display = caller(world, { id, kind: "display", secret: cookieOf(await screen.claim()).split("=")[1] });
  return Object.assign(display, { pages: async () => (await display.get("/display/session")).body.pages });
}
const choose = (adult, display, ...viewIds) => adult.send("PUT", `/displays/${display.id}/views`, { viewIds });
const card = (kind, more) => ({ kind, size: "half", ...more });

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
  const { household, ...shows } = (await get("/display/session")).body;
  assert.deepEqual([household.name, shows], ["Maple House", { scopes: ["today", "meals"] }]);
  assert.equal((await get("/today")).status, 200);
  for (const path of ["/home/tiles", "/displays", "/inbox"]) assert.equal((await get(path)).status, 403, path);

  assert.equal((await adult.send("DELETE", `/displays/${paired.id}`)).status, 204);
  assert.equal((await get("/today")).status, 401);
  assert.equal((await screen.claim()).status, 404, "its old cookie doesn't bring it back");
  assert.equal(code(await adult.post("/displays", { code: screen.code, name: "Again", scopes: ["today"] })), "no_such_code");
});

test("a browser that is a wall never acts as a parent", async () => {
  const home = await family("Maple House");
  const adult = await home.as("adult");
  const chore = await adult.made("/chores", { childId: home.children[0], title: "Feed the cat", points: 5 });
  const here = await home.as("adult"); // the browser that becomes the wall
  assert.equal((await here.get("/display/session")).status, 403, "a parent is no wall");
  const screen = await wall();
  await here.made("/displays", { code: screen.code, name: "Kitchen", scopes: ["today"] });
  const claimed = await screen.claim(here.cookie);
  const [display, session] = claimed.headers.getSetCookie();
  assert.match(session, /^__Host-session=; Path=\/; Max-Age=0;/);
  assert.equal((await here.get("/auth/me")).status, 401, "ended on the server too");

  const both = { Cookie: `${adult.cookie}; ${display.split(";")[0]}` };
  const ask = (method, path, body) => world.send(method, `/api${path}`, { headers: both, body });
  assert.equal((await ask("POST", `/today/chores/${chore.id}/complete`)).body.state, "pending");
  assert.equal((await ask("POST", `/children/${home.children[0]}/points`, { points: 5, reason: "x" })).status, 403);
  assert.equal((await adult.send("DELETE", `/displays/${claimed.body.id}`)).status, 204);
  assert.equal((await ask("GET", "/today")).status, 401, "nor once the wall is removed");
});

test("no page of a wall shows more than it may see, in the order that was chosen, until its view is removed", async () => {
  const home = await family("Maple House", ["Olive"], ["Robin", "Wren"]);
  const [robin, wren] = home.children;
  const adult = await home.as("adult");
  const wall = await home.as("display", { scopes: ["today", "meals"] });
  const pages = async () => (await wall.get("/display/session")).body.pages;
  const cards = [card("tvs"), card("meals"), card("today", { childId: wren }), card("home"), card("house", { houseCardId: "k3x9" })];
  const [kitchen, hall] = [await adult.made("/views", { name: "Kitchen", cards }), await adult.made("/views", { name: "Hall", cards: [card("calendar"), card("today")] })];
  assert.deepEqual([kitchen.cards, kitchen.mine], [cards, false]);
  assert.equal(await pages(), undefined);
  assert.deepEqual((await choose(adult, wall, kitchen.id, hall.id)).body.viewIds, [kitchen.id, hall.id]);
  const shown = { id: kitchen.id, name: "Kitchen", cards: [cards[1], cards[2]] };
  assert.deepEqual(await pages(), [shown, { id: hall.id, name: "Hall", cards: [card("today")] }]);
  assert.deepEqual((await choose(adult, wall, hall.id, kitchen.id)).body.viewIds, [hall.id, kitchen.id]);
  assert.deepEqual((await pages()).map(({ name }) => name), ["Hall", "Kitchen"]);

  // A child who is archived isn't on a wall any more, and a parent still finds the card.
  assert.equal((await adult.send("PATCH", `/children/${wren}`, { name: "Wren", archived: true, expectedVersion: 1 })).status, 200);
  assert.deepEqual((await pages())[1].cards, [cards[1]]);
  assert.deepEqual((await adult.get("/views")).body.views.find(({ id }) => id === kitchen.id).cards, cards);
  const edit = (cards) => adult.send("PUT", `/views/${kitchen.id}`, { name: "Kitchen", cards, expectedVersion: 1 });
  const wrong = {
    no_such_child: [cards, [card("today", { childId: crypto.randomUUID() })]],
    repeated_card: [[card("meals"), card("meals", { size: "full" })], [card("today"), card("today", { childId: robin })], [cards[4], cards[4]]],
    wrong_card: [[card("house")], [card("meals", { childId: robin })], [card("today", { houseCardId: "k3x9" })], [card("tasks")], [card("hours")], [card("training")]],
  };
  for (const [why, all] of Object.entries(wrong)) for (const cards of all) assert.equal(code(await edit(cards)), why, JSON.stringify(cards));
  assert.equal((await edit([card("house", { houseCardId: "a" }), card("house", { houseCardId: "b" })])).status, 200);
  assert.deepEqual((await pages())[1].cards, [], "a page without a card that it may see stays");
  assert.equal((await wall.get("/tvs/display")).status, 403);

  assert.equal((await adult.send("DELETE", `/views/${hall.id}`)).status, 204);
  assert.deepEqual((await pages()).map(({ name }) => name), ["Kitchen"]);
  assert.equal((await adult.send("DELETE", `/views/${kitchen.id}`)).status, 204);
  assert.equal(await pages(), undefined);
  assert.deepEqual((await adult.get("/displays")).body[0].viewIds, []);
});

test("what is one parent's own is on their own display only, and nobody else learns of it", async () => {
  const [home, other] = [await family("Maple House", ["Olive", "Ash"]), await family("Harbor House")];
  const [olive, ash, cora] = [await home.as("adult"), await home.as("adult", { adult: home.adults[1] }), await other.as("adult")];
  const shared = await olive.made("/views", { name: "Kitchen", cards: [card("today")] });
  const desk = await paired(olive, { mine: true });
  const [ashs, kitchen] = [await paired(ash, { mine: true }), await paired(ash)];
  const heard = await Promise.all([ash, ashs, kitchen, cora].map((one) => one.listen()));
  const hers = await Promise.all([olive, desk].map((one) => one.listen()));

  const own = await olive.made("/views", { name: "Olive's plan", cards: [card("tasks"), card("training"), card("meals")], mine: true });
  assert.equal(own.mine, true);
  const edit = { name: "Olive's day", cards: own.cards };
  assert.equal((await olive.send("PUT", `/views/${own.id}`, { ...edit, expectedVersion: 1 })).body.mine, true);
  assert.deepEqual((await choose(olive, desk, own.id, shared.id)).body.viewIds, [own.id, shared.id]);
  assert.deepEqual((await desk.pages()).map(({ name, cards }) => [name, cards.map(({ kind }) => kind)]), [["Olive's day", ["tasks", "training"]], ["Kitchen", ["today"]]]);
  for (const socket of heard) assert.deepEqual(await socket.heard(), []);
  for (const socket of hers) assert.ok((await socket.heard()).some(({ topic }) => topic === "views"));

  // For the other parent it is as if there were none.
  const secret = (answer) => assert.ok(!answer.text.includes(own.id) && !answer.text.includes("Olive's"), answer.text);
  const [views, displays] = [await ash.get("/views"), await ash.get("/displays")];
  for (const answer of [views, displays, await ash.get("/inbox"), await ash.get("/household/export")]) secret(answer);
  assert.deepEqual(views.body.views.map(({ id }) => id), [shared.id]);
  const seen = displays.body.find(({ id }) => id === desk.id);
  assert.deepEqual([seen.owner, seen.viewIds], [{ id: home.adults[0], name: "Olive" }, [shared.id]]);
  assert.ok((await olive.get("/household/export")).text.includes("Olive's day"));
  for (const parent of [ash, cora]) {
    for (const ask of [
      (id) => parent.send("PUT", `/views/${id}`, { ...edit, expectedVersion: 2 }),
      (id) => parent.send("DELETE", `/views/${id}`),
      (id) => choose(parent, kitchen, id),
      (id) => choose(parent, ashs, id),
    ]) {
      const [there, nowhere] = [await ask(own.id), await ask(crypto.randomUUID())];
      assert.deepEqual([there.status, there.body], [404, nowhere.body]);
    }
  }
  assert.equal(code(await choose(ash, desk, shared.id)), "not_your_display");
  assert.equal(code(await choose(olive, ashs, shared.id)), "not_your_display");
  assert.equal(code(await choose(olive, kitchen, own.id)), "not_your_display");
  // Whose they are counts at each read, whatever was stored before.
  await home.rows(`INSERT INTO wall_page (wall, place, view) VALUES ('${kitchen.id}', 0, '${own.id}'), ('${ashs.id}', 0, '${own.id}')`);
  for (const display of [kitchen, ashs]) secret(await display.get("/display/session"));
  secret(await ash.get("/displays"));

  // A parent can end the other's display. When the other one leaves, all of it goes with them.
  const second = await paired(olive, { mine: true });
  assert.equal((await ash.send("DELETE", `/displays/${second.id}`)).status, 204);
  assert.equal((await second.get("/today")).status, 401);
  // With another address too: whoever comes in with it may be somebody else.
  await ash.made("/views", { name: "Ash's plan", cards: [card("hours")], mine: true });
  assert.equal((await olive.send("PUT", `/adults/${home.adults[1]}`, { name: "Ash", email: "ash.desk@example.test" })).status, 200);
  assert.equal((await ashs.get("/display/session")).status, 401);
  const back = await home.as("adult", { adult: home.adults[1] });
  assert.deepEqual((await back.get("/views")).body.views.map(({ id }) => id), [shared.id]);
  assert.equal((await back.send("DELETE", `/adults/${home.adults[0]}`)).status, 204);
  assert.equal((await desk.get("/display/session")).status, 401);
  assert.deepEqual(await home.rows("SELECT json_quote(id) AS json FROM view"), [shared.id]);
  assert.deepEqual((await back.get("/displays")).body.map(({ id }) => id), [kitchen.id]);
});

test("a wall from before has the one view that it had", async () => {
  const home = await family("Maple House");
  const adult = await home.as("adult");
  const [first, plain] = [await home.as("display", { scopes: ["today"] }), await home.as("display", { scopes: ["today"] })];
  const view = await adult.made("/views", { name: "Kitchen", cards: [card("today")] });
  // The tables as they were, in a backup. Another object gets it, and then the steps that it hasn't had.
  await home.rows(`DROP TABLE wall_page;
    ALTER TABLE view DROP COLUMN owner;
    ALTER TABLE credential DROP COLUMN owner;
    CREATE TABLE wall_view (
        wall TEXT PRIMARY KEY REFERENCES credential (id) ON DELETE CASCADE,
        view TEXT NOT NULL REFERENCES view (id) ON DELETE CASCADE
    ) STRICT;
    CREATE INDEX wall_view_view ON wall_view (view);
    INSERT INTO wall_view (wall, view) VALUES ('${first.id}', '${view.id}');
    DELETE FROM step WHERE (area, number) IN (VALUES ('views', 1), ('credentials', 2))`);
  const store = crypto.randomUUID();
  const operator = async (object, call) => {
    const { status, json } = await world.object("HOUSEHOLD", object, { Operator: call });
    assert.ok(status < 300, json);
    return json && JSON.parse(json);
  };
  await operator(store, { Restore: await operator(home.store, "BackUp") });
  await operator(store, { TakeOver: { lost: false, parents: [] } });
  const get = async (who, path) => {
    const answer = await who.get(path);
    return answer.status === 503 ? who.get(path) : answer; // the Worker remembers the old one, once
  };
  assert.deepEqual((await get(first, "/display/session")).body.pages, [{ id: view.id, name: "Kitchen", cards: view.cards }]);
  assert.equal((await get(plain, "/display/session")).body.pages, undefined);
  assert.deepEqual((await get(adult, "/views")).body.views, [view]);
});

test("parents hear once when a wall turns up on another network, and the network is stored nowhere", async () => {
  const home = await family("Maple House");
  const token = randomBytes(32).toString("hex");
  await (await home.as("phone")).send("PUT", "/phone/session/push", { token, environment: "production" });
  const wall = await home.as("display", { scopes: ["today"] });
  const [first, second, third] = [address(), "2001:db8:1:2::3", address()];
  const from = async (ip) => assert.equal((await wall.send("GET", "/today", undefined, { headers: { "CF-Connecting-IP": ip } })).status, 200);
  const jobs = async () => (await home.rows("SELECT json_quote(key) AS json FROM job WHERE kind = 'send_push'")).length;
  // A home has two kinds of address, and the wall uses both in its first hour.
  await from(first);
  await from(second);
  await home.pass(2 * 24 * 60 * 60);
  await from(first);
  await from("2001:db8:1:2::4");
  assert.equal((await jobs()) + apple.sent.length, 0);

  await from(third);
  const [{ payload, replaces }] = await apple.to(token);
  assert.equal(payload.aps.alert.title, "A wall screen is on another network");
  assert.equal(replaces, `wall/${wall.id}`);
  await from(third);
  await from(first);
  for (const end = Date.now() + 5000; (await jobs()) > 0; ) assert.ok(Date.now() < end, "a notification is stuck");
  assert.equal(apple.sent.length, 1);
  const all = JSON.stringify([await home.everything(), await home.rows("SELECT json_array(wall, network, used) AS json FROM wall_network")]);
  assert.ok(![first, "2001:db8", "8193:3512", third].some((ip) => all.includes(ip)));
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
  const answers = await Promise.all(Array.from({ length: 200 }, () => adult.post("/displays", { code: "ZZZZZZ", name: "x", scopes: ["today"] }, { headers })));
  assert.ok(answers.some((answer) => answer.status === 429 && answer.headers.get("Retry-After") === "60"));
});
