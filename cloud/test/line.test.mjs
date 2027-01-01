// The line of the house: who gets one, that it says at once what somebody ended, and that it never gives more
// than the house would get by asking.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { connect } from "node:net";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { anHour } from "../local/things/tvs.mjs";
import { SITE, signature, start } from "../local/world.mjs";

const world = await start();
after(() => world.close());

const HOUR = 3600;
let families = 0;
const family = (more) => world.family({ name: "Maple House", adults: [["Olive", `line${families++}@example.test`]], children: ["Robin", "Wren"], ...more });
const gate = (home) => home.as("service", { scopes: ["tv:gate"] });
const line = (key) => key.listen("/house/line");
/** What only the operator can ask, straight at an object. */
const operator = (store, call) => world.object("HOUSEHOLD", store, { Operator: call });
const directory = (sql) => world.object("DIRECTORY", "directory", { Run: sql });
const until = async (what, done) => {
  for (const end = Date.now() + 10_000; !(await done()); await wait(20)) assert.ok(Date.now() < end, what);
};
/** Says `renew`, and gives all that came since the last time. The runtime's `pong` can come before the answer. */
const renew = async (open) => {
  const before = await open.heard();
  open.send("renew");
  await until("nobody answers", () => open.said.length > 0);
  return [...before, ...(await open.heard())];
};
/** A house that never ends a line: it takes no notice when the server closes it, like one that fell off the network. */
const deaf = async ({ secret }) => {
  const { hostname, port } = new URL(world.url);
  const socket = connect(Number(port), hostname);
  after(() => socket.destroy());
  let heard = "";
  socket.setEncoding("latin1").on("data", (data) => (heard += data)).on("error", () => {});
  const lines = ["GET /api/house/line HTTP/1.1", `Host: ${new URL(SITE).host}`, "Upgrade: websocket", "Connection: Upgrade", "Sec-WebSocket-Version: 13", `Sec-WebSocket-Key: ${randomBytes(16).toString("base64")}`, `Authorization: Bearer ${secret}`];
  socket.write(`${lines.join("\r\n")}\r\n\r\n`);
  await until("no line opens", () => heard.includes('"tvs"') || / (4|5)\d\d /.test(heard.split("\r\n")[0]));
  const text = Buffer.from("renew");
  // One short text frame, masked with zeros.
  return { opened: heard.startsWith("HTTP/1.1 101"), heard: () => heard, renew: () => socket.write(Buffer.concat([Buffer.of(0x81, 0x80 | text.length, 0, 0, 0, 0), text])) };
};
/** When each of them would be over. What is at the most stays there from one second to the next. */
const ends = (serverTime, list) => list.map(({ secondsRemaining, ...whose }) => ({ ...whose, until: secondsRemaining === 300 ? "most" : Date.parse(serverTime) / 1000 + secondsRemaining }));

test("no line for a wrong key, a page, or a family that isn't here", async () => {
  const home = await family();
  const [router, hub, phone, wall] = [await gate(home), await home.as("service", { scopes: ["tv:report"] }), await home.as("phone"), await home.as("display", { scopes: ["today", "tv"] })];
  const shows = { Authorization: `Bearer ${router.secret}` };
  const open = (headers) => world.listen(headers, "/house/line");
  assert.deepEqual((await open(shows)).first.map(({ tvs }) => tvs), [[]], "it says something at once");

  await assert.rejects(open({}), /401/);
  await assert.rejects(open({ Authorization: `Bearer ${router.secret.slice(0, -4)}AAAA` }), /401/);
  for (const key of [hub, phone]) await assert.rejects(line(key), /403 forbidden/, key.kind);
  // No page may open one, whatever it has: not with a cookie, and not from our own address.
  await assert.rejects(line(wall), /403 cross_origin/);
  for (const more of [{ Cookie: wall.cookie }, { Origin: SITE }, { Origin: "https://another.example" }]) await assert.rejects(open({ ...shows, ...more }), /403 cross_origin/);

  // Somebody who knows a child's device, but doesn't have its key, leaves no trace: parents hear when it is silent.
  const ipad = await home.as("device");
  const seen = () => home.rows(`SELECT json_array(used, (SELECT count(*) FROM nonce)) AS json FROM credential WHERE id = '${ipad.id}'`);
  const before = await seen();
  const forged = { ...signature(ipad.id, ipad.key, "GET", "/api/house/line"), "X-OpenCozy-Signature": randomBytes(64).toString("base64url") };
  await assert.rejects(open(forged), /401/);
  assert.deepEqual(await seen(), before);
  await assert.rejects(line(ipad), /403 forbidden/);

  const parent = await home.as("adult");
  assert.equal((await parent.send("DELETE", `/credentials/${router.id}`)).status, 204);
  await assert.rejects(line(router), /401/);

  // One line for each key, and eight for a household.
  const keys = await Promise.all(Array.from({ length: 9 }, () => gate(home)));
  const lines = [];
  for (const key of keys.slice(0, 8)) lines.push(await line(key));
  await assert.rejects(line(keys[8]), /429 too_many_lines/);
  const second = await line(keys[0]);
  assert.equal(await lines[0].end(), 1008, "the same key has another one");
  assert.equal((await renew(second)).length, 1, "and that one works");

  const later = await family({ started: false });
  const early = await gate(later);
  await assert.rejects(line(early), /409 not_started/);
  // The Worker still remembers that this one has started. The household asks.
  const back = await family();
  const theirs = await gate(back);
  assert.equal((await theirs.get("/tv/allowances")).status, 200);
  await operator(back.store, { Started: false });
  assert.equal((await theirs.get("/tv/allowances")).status, 200, "for up to a minute");
  await assert.rejects(line(theirs), /409 not_started/);
  await back.rows("UPDATE backup SET resting = 1 RETURNING 'true' AS json");
  await assert.rejects(line(theirs), /503 moved/);
});

test("a line ends with its key and with the family's stay, and says nothing more", async () => {
  const home = await family();
  const parent = await home.as("adult");
  const den = await parent.made("/tvs", { name: "Den TV" });
  const opens = () => parent.post("/tvs/open", { tvIds: [den.id], duration: "1h" });
  const closes = () => parent.post("/tvs/close", { tvIds: [den.id] });
  /** Ends, and `silent` is what it may not have said. */
  const over = async (open, code = 1008) => {
    assert.equal(await open.end(), code);
    assert.deepEqual(open.said, []);
  };

  const [first, second, third] = await Promise.all([gate(home), gate(home), gate(home)]);
  const [revoked, unnoticed, quiet] = [await line(first), await line(second), await line(third)];
  assert.equal((await parent.send("DELETE", `/credentials/${first.id}`)).status, 204);
  await over(revoked);
  // Each state is for a key that is looked up again: when something changes, and when the house asks.
  await home.rows(`DELETE FROM credential WHERE id IN ('${second.id}', '${third.id}') RETURNING 'true' AS json`);
  quiet.send("renew");
  await over(quiet);
  await opens();
  await over(unnoticed);

  // The family goes back to the server from before. Lines that are just being opened don't get through either.
  const keys = await Promise.all(Array.from({ length: 6 }, () => gate(home)));
  const stays = await line(keys[0]);
  const opening = Promise.allSettled(keys.slice(1).map(line));
  await operator(home.store, { Started: false });
  await closes();
  await over(stays);
  for (const { value, reason } of await opening) {
    if (value) assert.equal(await value.end(), 1008);
    else assert.match(reason.message, /409 not_started|closed: 1008/);
  }
  await operator(home.store, { Started: true });

  // The Directory knows more than the household, which nobody told that it was given up, or sent back. So it asks, but
  // not each time. (Only its clock goes on here. `pass` would also start its jobs, and they ask too.)
  for (const [wrong, right] of [[`store = '${crypto.randomUUID()}'`, `store = '${home.store}'`], ["started = 0", "started = 1"]]) {
    const lost = await line(keys[0]);
    await directory(`UPDATE household SET ${wrong} WHERE id = '${home.household}'`);
    assert.equal((await renew(lost)).length, 1, "for up to a minute");
    await home.rows("UPDATE clock SET seconds = seconds + 31 RETURNING 'true' AS json");
    lost.send("renew");
    await over(lost);
    await directory(`UPDATE household SET ${right} WHERE id = '${home.household}'`);
  }

  // It moves to another object.
  const moves = await line(keys[0]);
  const next = crypto.randomUUID();
  const { json } = await operator(home.store, "BackUp");
  assert.equal((await operator(next, { Restore: JSON.parse(json) })).status, 200);
  assert.equal((await operator(next, { TakeOver: { lost: false, parents: [] } })).status, 204);
  await over(moves, 1012);
});

test("whatever takes time away is on the line at once, with the numbers that the house would get by asking", async () => {
  const home = await family();
  const parent = await home.as("adult");
  const [robin] = home.children;
  const [den, attic] = [await parent.made("/tvs", { name: "Den TV" }), await parent.made("/tvs", { name: "Attic TV" })];
  const [router, portal] = [await gate(home), await home.as("service", { scopes: ["games:gate"], children: [robin] })];
  const [tvs, games] = [await line(router), await line(portal)];
  await renew(tvs);
  await anHour(parent, robin);

  /** What each line said last is what the house gets by asking now. */
  const told = async (what, online, playing) => {
    const [tv, game] = [(await tvs.heard()).at(-1), (await games.heard()).at(-1)];
    if (online) {
      assert.ok(tv, `${what}: nothing came`);
      assert.deepEqual(Object.keys(tv), ["serverTime", "tvs"], "only what this key may fetch");
      const { serverTime, allowances } = (await router.get("/tv/allowances")).body;
      assert.deepEqual(ends(tv.serverTime, tv.tvs), ends(serverTime, allowances), what);
      assert.deepEqual(tv.tvs.map(({ key }) => key).sort(), online, what);
    }
    if (playing) {
      assert.ok(game, `${what}: nothing came`);
      assert.deepEqual(Object.keys(game), ["serverTime", "games"]);
      const { serverTime, allowances } = (await portal.get("/games/allowances")).body;
      assert.deepEqual(ends(game.serverTime, game.games), ends(serverTime, allowances), what);
      assert.deepEqual(game.games.map(({ childId }) => childId), playing, what);
    }
  };
  const done = async (answer, status = 200) => assert.equal((await answer).status, status);
  const watch = () => done(parent.post(`/tvs/${den.id}/session`, { watcher: "child", childId: robin }));
  const hours = async (openHours) => {
    const { version } = (await parent.get("/tvs")).body.tvs.find(({ id }) => id === attic.id);
    await done(parent.send("PUT", `/tvs/${attic.id}`, { name: "Attic TV", room: null, openHours, expectedVersion: version }));
  };
  const clock = (hours) => new Date(Date.now() + hours * 3_600_000).toLocaleTimeString("en-GB", { timeZone: "America/New_York", hour: "2-digit", minute: "2-digit" });

  await watch();
  await told("a child watches", ["tv-1"]);
  await done(parent.post(`/tvs/${den.id}/session/end`));
  await told("a parent ends it", []);
  await done(parent.post("/tvs/open", { tvIds: [attic.id], duration: "1h" }));
  await told("a parent opens a TV", ["tv-2"]);
  await done(parent.post("/tvs/close", { tvIds: [attic.id] }));
  await told("and closes it", []);
  await hours({ start: clock(-1), end: clock(2) });
  await told("its open hours are now", ["tv-2"]);
  await hours({ start: clock(2), end: clock(4) });
  await told("they are later", []);
  const zone = async (timeZone) => done(parent.send("PATCH", "/household", { timeZone, expectedVersion: (await parent.get("/household")).body.version }));
  await zone("America/Noronha"); // two or three hours ahead
  await told("where the family lives now, they have begun", ["tv-2"]);
  await zone("America/New_York");
  await told("and back home they haven't", []);

  // The last minutes, where every second counts.
  const left = (seconds) => home.rows(`UPDATE credit SET used = seconds - ${seconds} WHERE closed = 0 RETURNING 'true' AS json`);
  await left(200);
  await watch();
  await told("less than the most is left", ["tv-1"]);
  await done(parent.post(`/tvs/${den.id}/session/end`));
  await left(0);

  const gift = async () => (await parent.post(`/children/${robin}/screen-time/grant`, { minutes: 30, target: "tv", startNow: false })).body.tv.credits.at(-1).id;
  const given = await gift();
  await watch();
  await told("a child watches with what they were given", ["tv-1"]);
  await done(parent.post(`/children/${robin}/tv/credits/${given}/forfeit`));
  await told("it is taken back", []);

  const hub = await home.as("service", { scopes: ["tv:report"] });
  await gift();
  await watch();
  await told("a child watches what is left", ["tv-1"]);
  await done(hub.post("/tv/power", { key: "tv-1", state: "off" }));
  await told("the TV is turned off", []);

  // Nobody does anything: a job ends what ran while the house was silent.
  await gift();
  await watch();
  await told("a child watches again", ["tv-1"]);
  await home.pass(301);
  await until("the job says it", () => tvs.said.at(-1)?.tvs.length === 0);
  await told("a job ends it", []);

  await done(parent.post(`/children/${robin}/screen-time/grant`, { minutes: 30, startNow: true }));
  await told("a child plays", undefined, [robin]);
  await done(parent.post(`/children/${robin}/screen-time/end`, { scope: "now", refund: false }));
  await told("a parent ends it", undefined, []);

  await done(parent.post(`/children/${robin}/screen-time/grant`, { minutes: 30, startNow: true }));
  await watch();
  await told("a child does both", ["tv-1"], [robin]);
  await done(parent.send("PATCH", `/children/${robin}`, { name: "Robin", archived: true, expectedVersion: 1 }));
  await told("and is archived", [], []);

  await done(parent.post("/tvs/open", { all: true, duration: "1h" }));
  await told("both are open", ["tv-1", "tv-2"]);
  await done(parent.send("DELETE", `/tvs/${attic.id}`), 204);
  await told("one is removed", ["tv-1"]);
});

test("only `renew` counts as asking, and anything else ends the line", async () => {
  const home = await family();
  const parent = await home.as("adult");
  const [robin] = home.children;
  const den = await parent.made("/tvs", { name: "Den TV" });
  await anHour(parent, robin);
  const router = await gate(home);
  const tvs = await line(router);
  const watch = async () => {
    const { status, body } = await parent.post(`/tvs/${den.id}/session`, { watcher: "child", childId: robin });
    return body.error?.code ?? status;
  };
  // It has heard something, when it opened and after a change, and it has pinged. It never asked.
  await parent.post("/tvs/open", { tvIds: [den.id], duration: "1h" });
  await parent.post("/tvs/close", { tvIds: [den.id] });
  assert.equal((await tvs.heard()).length, 2);
  assert.equal(await watch(), "house_silent");
  assert.equal((await renew(tvs)).length, 1);
  assert.equal(await watch(), 200);
  await parent.post(`/tvs/${den.id}/session/end`);
  await home.pass(70);
  await parent.post("/tvs/open", { tvIds: [den.id], duration: "1h" });
  await parent.post("/tvs/close", { tvIds: [den.id] });
  assert.equal(await watch(), "house_silent");

  // Parents hear that it is silent, and that it is back.
  const alert = async () => (await home.rows("SELECT CAST(told AS TEXT) AS json FROM house"))[0];
  await home.pass(300);
  await until("the parents hear it", async () => (await alert()) === 1);
  await renew(tvs);
  assert.equal(await alert(), 0);

  // Too soon, or not what it may say.
  tvs.send("renew");
  assert.equal(await tvs.end(), 1008);
  for (const word of ["renew ", "x".repeat(17), new Uint8Array([114, 101, 110, 101, 119])]) {
    const open = await line(router);
    open.send(word);
    assert.equal(await open.end(), 1008);
  }
  assert.equal((await router.get("/tv/allowances")).status, 200, "and asking still works");

  // What a line says that was closed here doesn't count, also when its other end goes on. Many of those are too many.
  const gone = await deaf(router);
  const next = await line(router);
  await home.pass(70);
  gone.renew();
  await next.heard();
  assert.equal(await watch(), "house_silent");
  let most = 0;
  while ((await deaf(router)).opened) assert.ok(++most < 40, "no end to them");
  await assert.rejects(line(router), /429 too_many_lines/);
});

test("a line goes on after the household has slept, and is still the same key's", async () => {
  const home = await family();
  const parent = await home.as("adult");
  const den = await parent.made("/tvs", { name: "Den TV" });
  const [router, other] = await Promise.all([gate(home), gate(home)]);
  const [tvs, stays] = [await line(router), await line(other)];
  await renew(tvs);

  await home.pass(31); // long enough for it to ask the Directory again
  await home.sleep();
  // Nobody calls it by its name. The line alone wakes it up.
  const [state] = await renew(tvs);
  assert.deepEqual(state.tvs, []);
  assert.ok((await home.rows("SELECT CAST(asked - unixepoch() AS TEXT) AS json FROM house"))[0] >= 30, "it counts as asking");
  await home.sleep();
  await parent.post("/tvs/open", { tvIds: [den.id], duration: "1h" });
  for (const open of [tvs, stays]) assert.deepEqual((await open.heard()).at(-1).tvs, [{ key: "tv-1", secondsRemaining: 300 }]);

  await home.sleep();
  assert.equal((await parent.send("DELETE", `/credentials/${router.id}`)).status, 204);
  assert.equal(await tvs.end(), 1008);
  assert.deepEqual(tvs.said, []);
  assert.equal((await renew(stays)).length, 1, "the other key's goes on");
});

test("the house doesn't hear the family's live updates, and nobody else hears the line", async () => {
  const home = await family();
  const parent = await home.as("adult");
  const [childId] = home.children;
  const [router, portal] = [await gate(home), await home.as("service", { scopes: ["games:gate"] })];
  const [tvs, games] = [await line(router), await line(portal)];
  const [phone, wall, page] = [await home.as("phone"), await home.as("display", { scopes: ["today", "tv"] }), await home.as("device-web")];
  await assert.rejects(page.listen("/house/line"), /403/);
  const screens = await Promise.all([parent, phone, wall].map((one) => one.listen()));

  await parent.made("/tvs", { name: "Den TV" });
  await parent.made("/chores", { childId, title: "Feed the fish", points: 2 });
  await parent.post("/tvs/open", { all: true, duration: "1h" });
  // The router hears of the TV twice and then its answer, and the other one of the child's day.
  const [states, plays] = [await renew(tvs), await games.heard()];
  assert.deepEqual([states.length, plays.length], [3, 1]);
  for (const state of states) assert.deepEqual(Object.keys(state), ["serverTime", "tvs"]);
  assert.deepEqual(Object.keys(plays[0]), ["serverTime", "games"]);
  assert.doesNotMatch(JSON.stringify([states, plays]), /Robin|Den|fish/, "no names");
  for (const screen of screens) {
    const heard = await screen.heard();
    assert.deepEqual(heard, [{ topic: "tv" }, { topic: "today", childId }, { topic: "tv" }]);
  }
});
