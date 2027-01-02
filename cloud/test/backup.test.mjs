// Backups: what comes back is what was there, only the right key opens it, nobody who was removed comes
// back with it, and a family is never in two places.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readdirSync } from "node:fs";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import * as apple from "../local/outside/apple.mjs";
import { caller, each, here, start, token } from "../local/world.mjs";

const world = await start();
after(() => world.close());

const folder = new URL("../local/things/", import.meta.url);
const areas = await Promise.all(readdirSync(folder).map((file) => import(new URL(file, folder))));

/** What only the operator can ask, straight at an object. */
async function operator(store, call, at = world) {
  const { status, json, code } = await at.object("HOUSEHOLD", store, { Operator: call });
  return { status, code, body: json && JSON.parse(json) };
}
/** As the operator does: looks first, then asks for exactly that. */
async function erase(store, at = world) {
  const { rest } = (await operator(store, "Holds", at)).body;
  return operator(store, { Erase: { object: store, rest: rest ?? "" } }, at);
}
const directory = (call) => world.object("DIRECTORY", "directory", call);
const quiet = (yes) => directory({ Quiet: yes });
const bucket = async (at = world) => (await at.server.getWorker().getEnv()).BACKUPS;
const files = async (home) => (await (await bucket()).list({ prefix: `${home.household}/` })).objects.map(({ key }) => key);

/** Every row of every table in an object as text, found by asking the database and not the code that makes backups. */
async function tables(store) {
  const rows = (sql) => world.object("HOUSEHOLD", store, { Local: { Rows: sql } });
  const names = await rows("SELECT json_array(name, (SELECT json_group_array(name) FROM pragma_table_info(part.name))) AS json FROM sqlite_schema AS part WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name <> 'sqlite_sequence'");
  const all = {};
  await each(names, async ([name, columns]) => {
    all[name] = await rows(`SELECT json_quote('' || json_array(rowid, ${columns.join(", ")})) AS json FROM ${name} ORDER BY rowid`);
  });
  all.schema = await rows("SELECT json_array(type, name, sql) AS json FROM sqlite_schema WHERE sql IS NOT NULL AND name NOT LIKE '\\_%' ESCAPE '\\' ORDER BY type, name");
  return all;
}

async function until(what, done) {
  for (const end = Date.now() + 15_000; ; await wait(50)) {
    const found = await done();
    if (found) return found;
    if (Date.now() > end) throw new Error(`waited in vain: ${what}`);
  }
}

test("a family comes back as it was, in one place only, and without those who were removed since", async () => {
  const home = await world.family({ name: 'Maple "House" 🍁', adults: [["Olive", "olive@example.test"], ["Basil", "basil@example.test"]], children: ["Robin", "Wren"] });
  const [childId] = home.children;
  const [adult, display, phone, lost, wall, key] = await Promise.all(["adult", "display", "phone", "phone", "display", "service"].map((kind) => home.as(kind)));
  const all = await home.as("display", { scopes: ["today", "chores:complete", "points:read"] });
  for (const area of areas) await area.make({ home, adult, display: all, childId });
  const chore = await adult.made("/chores", { childId, title: "Feed the cat", points: 7 });
  const command = crypto.randomUUID();
  const paid = await adult.post(`/today/chores/${chore.id}/complete`, {}, { key: command });
  assert.equal(paid.status, 200);
  // More than one piece and more than one page of rows.
  await home.rows(`WITH RECURSIVE n (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM n WHERE n < 5000)
    INSERT INTO task (id, kind, child, title, points, days, since, steps, created, archived)
    SELECT 'old-' || n, 'chore', '${childId}', 'Bücher ' || n || hex(randomblob(60)), 9007199254740993, 1, '2026-01-01', '[]', 1, 1 FROM n`);
  const device = await home.as("device");
  const page = await home.as("device-web", { device: device.id });
  const view = caller(world, { kind: "adult", secret: /=([^;]+)/.exec((await lost.post("/phone/web-session")).headers.get("Set-Cookie"))[1] });
  const [door] = await home.rows(`SELECT json_quote(door) AS json FROM credential WHERE id = '${device.id}'`);
  await home.rows(`INSERT INTO code (door, adult, challenge, until) VALUES ('a code that waits', '${home.adults[0]}', '', 9999999999)`);
  const history = await adult.get(`/children/${childId}/history`);

  const { body: file } = await operator(home.store, "BackUp");
  const before = await tables(home.store);
  const notKept = { claude_proposal: [], claude_use: [], claude_yes: [], help_question: [] };
  assert.ok(before.task.length > 5000 && before.entry.length > 0 && before.command.length > 0);
  // What happens after it isn't in it, but whoever is out stays out.
  assert.equal((await adult.post("/chores", { childId, title: "Too late", points: 1 })).status, 201);
  for (const path of [`/phones/${lost.id}`, `/displays/${wall.id}`, `/credentials/${key.id}`]) assert.equal((await adult.send("DELETE", path)).status, 204);
  await home.removeAdult(home.adults[1]);
  await world.object("DIRECTORY", "directory", { Doors: { household: home.household, store: home.store, doors: [{ number: 1_000_000, key: door, until: null, open: false }] } });

  const [old, store] = [home.store, crypto.randomUUID()];
  assert.equal((await operator(store, { Restore: file })).status, 200);
  const there = await tables(store);
  assert.deepEqual(JSON.parse(there.backup[0]).slice(0, 5), [1, 1, 0, 1, file], "it rests");
  for (const name of Object.keys(notKept)) assert.ok(before[name].length > 0, name);
  assert.deepEqual({ ...there, backup: before.backup }, { ...before, ...notKept }, "nor what was asked an AI service, nor the yes to Claude and what it proposed");
  await assert.rejects(world.object("HOUSEHOLD", store, { SignOut: "x" }), /410/);
  assert.equal((await phone.get("/children")).status, 200, "the old one still answers");
  assert.equal((await operator(store, { Restore: file })).code, "not_empty");

  const over = { TakeOver: { lost: false, parents: [] } };
  const socket = await all.listen();
  assert.equal((await operator(store, over)).status, 204);
  assert.equal(await socket.end(), 1012, "the wall connects again");
  await assert.rejects(all.listen(), /503/, "the Worker still remembers the old one, once");
  await (await all.listen()).heard();
  await assert.rejects(world.object("HOUSEHOLD", old, { SignOut: "x" }), /410/);
  assert.equal((await adult.get("/children")).status, 200);
  assert.deepEqual((await adult.get(`/children/${childId}/history`)).body, history.body);
  const again = await adult.post(`/today/chores/${chore.id}/complete`, {}, { key: command });
  assert.deepEqual([again.headers.get("Idempotent-Replayed"), again.text], ["true", paid.text]);
  assert.deepEqual([(await phone.get("/children")).status, (await display.get("/household")).status], [200, 403]);
  for (const out of [lost, view, wall, key, device, page]) assert.equal((await out.get("/children")).status, 401, out.kind);
  const open = await tables(store);
  assert.deepEqual([open.code, open.help_setup, open.help_answer], [[], [], []], "and AI help is off until everybody says yes again");
  const enters = async (email) => (await world.signIn(token(email))).headers.get("Location");
  assert.deepEqual([await enters("olive@example.test"), await enters("basil@example.test")], ["/", "/login?error=no_adult"]);
  assert.equal((await operator(store, over)).status, 204, "asked twice");

  // The old one, resting or back after it was given up as lost, has nothing to say any more: neither its old
  // copy as the newest backup, nor the door of a wall that was removed since.
  assert.equal((await adult.send("DELETE", `/displays/${display.id}`)).status, 204);
  const known = async () => [await files(home), await world.object("DIRECTORY", "directory", { Home: home.household })];
  const now = await known();
  for (const resting of [1, 0]) {
    for (const call of ["BackUp", "OpenDoors", { Started: false }]) {
      await home.rows(`UPDATE backup SET resting = ${resting}`);
      assert.equal((await operator(old, call)).code, "moved", JSON.stringify([resting, call]));
    }
  }
  assert.deepEqual(await known(), now);
  await assert.rejects(operator(store, "Rest"), /500/, "only another object can ask that");
  assert.equal((await adult.get("/children")).status, 200);

  // Only the new one makes backups, and the way back is the same way.
  home.store = store;
  await home.pass(86_400);
  await until("a backup of the new one", async () => (await files(home)).length === 2);
  assert.equal((await operator(old, over)).status, 204);
  await until("the old one", async () => (await adult.get("/children")).status === 200);
  assert.equal((await display.get("/household")).status, 401, "a wall that was removed at the other one");
  await assert.rejects(world.object("HOUSEHOLD", store, { SignOut: "x" }), /410/);
});

test("a key that let a program act as a parent opens nothing, where it was made and after a backup from then", async () => {
  const home = await world.family({ name: "Aspen House", adults: [["Olive", "aspen@example.test"]], children: ["Robin"] });
  const [adult, house] = [await home.as("adult"), await home.as("service", { scopes: ["children:read"] })];
  const { id: tv } = await adult.made("/tvs", { name: "Den TV" });
  const secret = `oca_${randomBytes(32).toString("base64url")}`;
  const door = createHash("sha256").update(`bearer:${secret}`).digest("base64url");
  const program = caller(world, { kind: "service", secret });
  // The tables as they were, with such a key, a TV that it opened, and its door at the Directory.
  await home.rows(`ALTER TABLE tv_opening ADD COLUMN assistant INTEGER NOT NULL DEFAULT 0 CHECK (assistant IN (0, 1));
    INSERT INTO tv_opening (id, tv, action, at, until, adult, assistant) VALUES ('${crypto.randomUUID()}', '${tv}', 'open', 1, 2, '${home.adults[0]}', 1);
    INSERT INTO credential (id, kind, door, adult, scopes, name, created) VALUES ('${crypto.randomUUID()}', 'assistant', '${door}', '${home.adults[0]}', '["children:read"]', 'Old', 1);
    DELETE FROM step WHERE area = 'keys' OR (area = 'tvs' AND number = (SELECT max(number) FROM step WHERE area = 'tvs'))`);
  assert.equal((await operator(home.store, "OpenDoors")).status, 204);
  const leads = async () => (await directory({ Find: door })) !== "Nowhere";
  assert.equal(await leads(), true);
  const { body: file } = await operator(home.store, "BackUp");

  const gone = async (store) => {
    const rows = (sql) => world.object("HOUSEHOLD", store, { Local: { Rows: sql } });
    assert.deepEqual(await rows("SELECT json_quote(id) AS json FROM credential WHERE kind = 'assistant'"), []);
    assert.equal((await program.get("/children")).status, 401);
    assert.deepEqual((await adult.get("/credentials")).body.items.map(({ id }) => id), [house.id]);
    assert.deepEqual((await adult.get("/tvs/history")).body.openings.map(({ tvName }) => tvName), ["Den TV"]);
    assert.equal((await house.get("/children")).status, 200, "the house's own key stays");
  };
  await home.crash(); // it starts again, with this version
  await gone(home.store);
  await home.as("phone"); // the next door that opens
  await until("the Directory", async () => !(await leads()));

  const store = crypto.randomUUID();
  assert.equal((await operator(store, { Restore: file })).status, 200);
  assert.equal((await operator(store, { TakeOver: { lost: false, parents: [] } })).status, 204);
  await until("the new one", async () => (await adult.get("/children")).status === 200);
  await gone(store);
  assert.equal(await leads(), false);
});

test("a copy is erased for good, and a family's home never is", async () => {
  const family = (name) => world.family({ name, adults: [["Olive", `${name.split(" ")[0]}@example.test`]], children: ["Robin", "Wren"] });
  const [home, other] = [await family("Alder House"), await family("Birch House")];
  const adult = await home.as("adult");
  const { body: file } = await operator(home.store, "BackUp");
  const [old, copy, next, spare] = [home.store, crypto.randomUUID(), crypto.randomUUID(), crypto.randomUUID()];
  for (const store of [copy, next, spare]) assert.equal((await operator(store, { Restore: file })).status, 200);
  await adult.made("/chores", { childId: home.children[0], title: "Feed the cat", points: 7 });
  const there = await tables(old);
  const held = async (store) => (await operator(store, "Holds")).body;

  const { rest, changed, ...rests } = await held(copy);
  const stays = { object: old, changed: (await held(old)).changed, backup: null };
  assert.deepEqual(rests, { household: home.household, name: "Alder House", children: 2, backup: file, home: stays });
  assert.ok(Math.abs(Date.now() - new Date(changed)) < 60_000, changed);

  // The home: awake, and also when it rests because a move stopped halfway.
  assert.equal((await erase(old)).code, "not_resting");
  await home.rows("UPDATE backup SET resting = 1, rest = 'halfway'");
  assert.equal((await erase(old)).code, "no_other_home");
  assert.equal((await erase(copy)).code, "home_unconfirmed", "it may not be there");
  await home.rows("UPDATE backup SET resting = 0, rest = NULL");
  // The copy: not without an answer from the Directory, by another's name, or when it wasn't looked at.
  await quiet(true);
  assert.equal((await erase(copy)).code, "no_answer");
  await quiet(false);
  assert.equal((await operator(copy, { Erase: { object: old, rest } })).code, "another_object");
  assert.equal((await operator(copy, { Erase: { object: copy, rest: (await held(next)).rest } })).code, "changed_since");
  assert.equal(await directory({ Erase: { household: home.household, store: copy, home: next } }), "Taken", "it has moved meanwhile");
  assert.equal((await held(copy)).rest, rest, "nothing went");

  const left = (store) => world.object("HOUSEHOLD", store, { Local: { Rows: "SELECT json_quote(name) AS json FROM sqlite_schema WHERE name NOT LIKE '\\_%' ESCAPE '\\'" } });
  const gone = async (store) => {
    assert.deepEqual((await operator(store, { Erase: { object: store, rest } })).body, { empty: true }, "asked twice");
    for (const call of ["Who", "Holds", "BackUp", { Started: true }]) assert.equal((await operator(store, call)).status, 404, JSON.stringify(call));
    for (const call of [{ Restore: file }, { TakeOver: { lost: true, parents: [] } }]) assert.equal((await operator(store, call)).code, "erased");
    for (const call of ["Rest", { SignOut: "x" }]) await assert.rejects(world.object("HOUSEHOLD", store, call), /410/);
    assert.deepEqual(await left(store), []);
  };
  assert.deepEqual((await erase(copy)).body, { empty: true });
  await gone(copy);
  assert.deepEqual(await tables(old), there);
  // A move there that was on its way comes too late.
  const before = await directory({ Home: home.household });
  await assert.rejects(directory({ Move: { household: home.household, store: copy, doors: [] } }), /500/);
  assert.deepEqual(await directory({ Home: home.household }), before);
  // Neither does whoever had the Directory's word from before that fill it again.
  await directory({ Run: "DELETE FROM erased" });
  assert.equal((await operator(copy, { Restore: file })).code, "erased");
  await directory({ Run: `INSERT INTO erased (store) VALUES ('${copy}')` });
  await home.crash();
  await gone(copy);

  // The family lives in the new one for a while and goes back. What came there wasn't there when somebody looked.
  const over = { TakeOver: { lost: false, parents: [] } };
  const { rest: first } = await held(next);
  for (const store of [next, old]) assert.equal((await operator(store, over)).status, 204);
  assert.equal((await operator(next, { Erase: { object: next, rest: first } })).code, "changed_since");
  // It moves for good. Now the one from before can go, and only that one.
  assert.equal((await operator(next, over)).status, 204);
  assert.equal((await erase(next)).code, "not_resting");
  assert.deepEqual((await erase(old)).body, { empty: true });
  await gone(old);

  // The Directory is wrong: it names the one that was erased, one that rests, or another family's.
  await directory({ Run: "DELETE FROM erased" });
  await directory({ Run: `UPDATE household SET store = '${crypto.randomUUID()}' WHERE id = '${other.household}'` });
  for (const wrong of [old, spare, other.store]) {
    await directory({ Run: `UPDATE household SET store = '${wrong}' WHERE id = '${home.household}'` });
    assert.deepEqual([(await held(next)).rest, (await held(next)).home], [null, { object: wrong }], "looking changes nothing");
    await world.object("HOUSEHOLD", next, { Local: { Rows: "UPDATE backup SET resting = 1, rest = 'lost' RETURNING 'true' AS json" } });
    assert.equal((await erase(next)).code, "home_unconfirmed", wrong);
    await world.object("HOUSEHOLD", next, { Local: { Rows: "UPDATE backup SET resting = 0, rest = NULL RETURNING 'true' AS json" } });
  }
  await directory({ Run: `UPDATE household SET store = '${old}' WHERE id = '${home.household}'` });
  assert.equal((await operator(next, { TakeOver: { lost: true, parents: [] } })).status, 204);
  await until("the new one", async () => (await adult.get("/children")).status === 200);
});

test("no family is left without a parent, and an object that comes back too late stays out of it", async () => {
  const home = await world.family({ name: "Willow House", adults: [["Olive", "willow@example.test"]], children: ["Robin"] });
  const [display, later, last] = await Promise.all(["display", "display", "display"].map((kind) => home.as(kind, { scopes: ["today"] })));
  const [olive] = home.adults;
  const enters = async () => (await world.signIn(token("willow@example.test"))).headers.get("Location");
  const { body: file } = await operator(home.store, "BackUp");
  await home.removeAdult(olive);
  const store = crypto.randomUUID();
  assert.equal((await operator(store, { Restore: file })).status, 200);
  assert.equal((await operator(store, { TakeOver: { lost: false, parents: [] } })).code, "no_parent");
  assert.equal((await display.get("/today")).status, 200, "the old one still answers");
  assert.equal(await enters(), "/login?error=no_adult");
  assert.equal((await operator(store, { TakeOver: { lost: true, parents: [olive] } })).status, 204);
  assert.equal(await enters(), "/");
  assert.deepEqual([(await display.get("/today")).status, (await display.get("/today")).status], [503, 200]);

  // The old one was given up as lost and never heard of it. Its night comes, with an old copy.
  await home.rows("UPDATE backup SET resting = 0");
  await home.pass(86_400);
  await until("it rests again", async () => (await home.rows("SELECT CAST(resting AS TEXT) AS json FROM backup"))[0] === 1);
  assert.deepEqual(await files(home), [file]);
  assert.equal((await display.get("/today")).status, 200);
  // Or somebody whom the Worker still sends there opens a door. Nobody who signs in later is kept out by that.
  await home.rows("UPDATE backup SET resting = 0");
  const nobodys = await home.as("display");
  assert.deepEqual(await home.rows("SELECT CAST(resting AS TEXT) AS json FROM backup"), [1], "it stops at once");
  assert.equal((await nobodys.get("/today")).status, 401);
  const Cookie = (await world.signIn(token("willow@example.test"))).headers.get("Set-Cookie").split(";")[0];
  assert.equal((await world.send("GET", "/api/children", { headers: { Cookie } })).status, 200);

  // The Directory loses the doors, and then everything.
  await world.object("DIRECTORY", "directory", { Move: { household: home.household, store, doors: [] } });
  assert.equal((await later.get("/today")).status, 401);
  assert.equal((await operator(store, "OpenDoors")).status, 204);
  assert.deepEqual([(await last.get("/today")).status, await enters()], [200, "/"]);
  const elsewhere = await start();
  try {
    const good = await (await (await bucket()).get(file)).arrayBuffer();
    await (await bucket(elsewhere)).put(file, good);
    assert.equal((await operator(store, { Restore: file }, elsewhere)).status, 200);
    assert.equal((await operator(store, { TakeOver: { lost: false, parents: [] } }, elsewhere)).status, 404);
    assert.equal((await erase(store, elsewhere)).code, "no_other_home", "it may be all there is of this family");
    assert.equal((await operator(store, { TakeOver: { lost: true, parents: [] } }, elsewhere)).status, 204);
    assert.equal((await elsewhere.signIn(token("willow@example.test"))).headers.get("Location"), "/");
  } finally {
    await elsewhere.close();
  }
});

test("a backup opens only with the key, whole, unchanged and under its own name", async () => {
  const home = await world.family({ name: "Harbor House", adults: [["Olive", "harbor@example.test"]], children: ["Robin"] });
  await home.rows(`WITH RECURSIVE n (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM n WHERE n < 20)
    INSERT INTO adult (id, name, email, created, removed) SELECT 'old-' || n, hex(randomblob(40000)), n, 1, 1 FROM n`);
  const { body: file } = await operator(home.store, "BackUp");
  const r2 = await bucket();
  const good = Buffer.from(await (await r2.get(file)).arrayBuffer());
  for (const word of ["Harbor", "Robin", "CREATE", home.children[0]]) assert.ok(!good.includes(word), word);

  const first = 4 + good.readUInt32BE(0);
  assert.ok(first < good.length, "more than one piece");
  const flipped = Buffer.from(good);
  flipped[good.length - 100] ^= 1;
  const other = await world.family({ name: "Maple House", adults: [["Olive", "maple@example.test"]], children: [] });
  const bad = {
    changed: [file, flipped],
    "without its end": [file, good.subarray(0, first)],
    "in another order": [file, Buffer.concat([good.subarray(first), good.subarray(0, first)])],
    empty: [file, Buffer.alloc(0)],
    "as if it were newer": [`${home.household}/2027-01-01T00:00:00Z`, good],
    "as another family's": [`${other.household}/${file.split("/")[1]}`, good],
  };
  const store = crypto.randomUUID();
  for (const [why, [name, bytes]] of Object.entries(bad)) {
    await r2.put(name, bytes);
    assert.equal((await operator(store, { Restore: name })).code, "backup_unreadable", why);
  }
  const elsewhere = await start({ ...here, secrets: { ...here.secrets, SEAL_KEY: randomBytes(32).toString("base64") } });
  try {
    await (await bucket(elsewhere)).put(file, good);
    assert.equal((await operator(store, { Restore: file }, elsewhere)).code, "backup_unreadable", "another key");
  } finally {
    await elsewhere.close();
  }
  await other.rows("INSERT INTO step (area, number) VALUES ('people', 99)");
  const { body: newer } = await operator(other.store, "BackUp");
  assert.equal((await operator(store, { Restore: newer })).code, "backup_newer");
  // Nothing of all that has stayed.
  await r2.put(file, good);
  assert.equal((await operator(store, { Restore: file })).status, 200);
});

test("every night there is one, old ones go, and parents hear when it stops working", async () => {
  const home = await world.family({ name: "Cedar House", adults: [["Olive", "cedar@example.test"]], children: ["Robin"] });
  const state = async () => (await home.rows("SELECT json_array(told, worked) AS json FROM backup"))[0];
  const tries = async () => (await home.rows("SELECT CAST(tries AS TEXT) AS json FROM job WHERE kind = 'backup'"))[0];
  // Until the job has put itself off, its alarm still runs, and would take the next time that goes by for its own.
  const over = (what, done) => until(what, async () => (await done()) && (await tries()) === 0);
  await home.pass(86_400);
  await over("the first", async () => (await files(home)).length === 1);
  const [first] = await files(home);
  const [due] = await home.rows("SELECT json_quote(strftime('%FT%TZ', due, 'unixepoch')) AS json FROM job WHERE kind = 'backup' AND tries = 0");
  assert.equal(new Date(due).toLocaleTimeString("en-US", { timeZone: "America/New_York" }), "3:00:00 AM");
  await home.pass(31 * 86_400);
  await until("the next", async () => (await files(home)).some((name) => name > first));
  await over("the end of the first", async () => !(await files(home)).includes(first));

  const address = randomBytes(32).toString("hex");
  const phone = await home.as("phone");
  assert.equal((await phone.send("PUT", "/phone/session/push", { token: address, environment: "production" })).status, 200);
  // The first night it fails, at a column that JSON can't hold exactly. The second it ends the whole runtime.
  const [, worked] = await state();
  await home.rows("CREATE TABLE odd (value REAL) STRICT");
  await home.pass(86_400);
  await until("a try", async () => (await tries()) > 0);
  assert.deepEqual(await state(), [0, worked], "it may still work tomorrow");
  await home.rows("DROP TABLE odd");
  await home.rows("UPDATE clock SET crashes = 1");
  await home.pass(30 * 3600).catch(() => {}); // the answer may be lost in the crash
  const [heard] = await apple.to(address);
  assert.equal(heard.payload.aps.alert.title, "Backups have stopped working");
  await world.back();
  assert.deepEqual(await state(), [1, worked]);
  assert.ok(world.log().some((line) => /^panic at .*local\.rs/.test(line)), "it did crash");
  await home.rows("UPDATE clock SET crashes = 0");
  await home.pass(3600);
  await over("it works again", async () => (await state())[0] === 0);
  assert.equal((await apple.to(address)).length, 1, "once");

  // Nobody says whether the family is still here. This could be an old copy, so it writes nothing and tries again.
  const nights = await files(home);
  await quiet(true);
  await home.pass(3 * 86_400);
  await until("they hear of that too", async () => (await apple.to(address)).length === 2);
  await until("a try", async () => (await tries()) > 0);
  assert.deepEqual(await files(home), nights);
  await quiet(false);
  await home.pass(3600);
  await over("it works again", async () => (await state())[0] === 0);
  assert.equal((await files(home)).length, nights.length + 1);
});
