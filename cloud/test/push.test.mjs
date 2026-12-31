// Notifications: who gets them, that they say nothing about anybody, and that addresses stay secret.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { APP_NAME } from "../local/name.mjs";
import * as apple from "../local/outside/apple.mjs";
import { start } from "../local/world.mjs";

const world = await start();
after(() => world.close());

const address = () => randomBytes(32).toString("hex");
const register = async (caller, token, environment = "production") => {
  const answer = await caller.send("PUT", caller.kind === "phone" ? "/phone/session/push" : "/device/push", { token, environment });
  assert.equal(answer.status, 200, answer.text);
};
const until = async (done) => {
  for (const end = Date.now() + 10_000; !(await done()); await wait(20)) assert.ok(Date.now() < end, "it never happened");
};
let families = 0;
async function family() {
  families += 1;
  const home = await world.family({ name: "Marmalade House", adults: [["Olive", `olive${families}@example.test`], ["Ash", `ash${families}@example.test`]], children: ["Robin"] });
  const adult = await home.as("adult");
  const wall = await home.as("display", { scopes: ["today"] });
  /** A child finishes something, and it waits for a parent: its ID in the inbox. */
  home.ask = async () => {
    const chore = await adult.made("/chores", { childId: home.children[0], title: "Feed Biscuit", points: 3 });
    assert.equal((await wall.post(`/today/chores/${chore.id}/complete`)).status, 200);
    return (await adult.get("/inbox")).body.items.at(-1).id;
  };
  home.approve = async (item) => assert.equal((await adult.post(`/inbox/${item}/approve`)).status, 200);
  /** Every notification was sent or given up. */
  home.quiet = () => until(async () => (await home.rows("SELECT json_quote(key) AS json FROM job WHERE kind = 'send_push'")).length === 0);
  return Object.assign(home, { adult });
}

test("parents hear that something waits, without a name, and that it was answered", async () => {
  const home = await family();
  const [olive, ash, kid] = [address(), address(), address()];
  await register(await home.as("phone"), olive.toUpperCase());
  await register(await home.as("phone", { adult: home.adults[1] }), ash, "development");
  await register(await home.as("device"), kid);
  const item = await home.ask();
  for (const token of [olive, ash]) {
    const [{ until: end, ...first }] = await apple.to(token);
    assert.deepEqual(first, {
      to: token,
      sandbox: token === ash,
      type: "alert",
      replaces: item,
      payload: {
        aps: { alert: { title: "Something needs your OK", body: `Open ${APP_NAME} to see it.` }, sound: "default", badge: 1, "thread-id": "opencozy-approvals" },
        opencozy: { type: "approval.pending", itemId: item, pendingCount: 1 },
      },
    });
    assert.ok(end > Date.now() / 1000);
  }
  await home.approve(item);
  const [, second] = await apple.to(olive, 2);
  assert.deepEqual([second.type, second.payload], ["background", { aps: { "content-available": 1 }, opencozy: { type: "approval.resolved", itemId: item, pendingCount: 0 } }]);
  await home.quiet();
  assert.ok(!apple.asked.includes(kid), "a child's device hears nothing of it");
  assert.ok(!/marmalade|robin|olive|biscuit/i.test(JSON.stringify(apple.sent)));
  // In the database nothing can be read that would let somebody else send.
  const all = JSON.stringify(await home.everything());
  assert.ok(![olive, ash, kid, "eyJ"].some((secret) => all.includes(secret)));
});

test("whoever is signed out, removed, moved or muted gets nothing more", async () => {
  const home = await family();
  const names = ["out", "removed", "stopped", "moved", "muted", "stays"];
  const tokens = Object.fromEntries(names.map((name) => [name, address()]));
  const phones = {};
  for (const name of names) await register((phones[name] = await home.as("phone", { adult: home.adults[name === "muted" ? 1 : 0] })), tokens[name]);
  const registered = async () => (await home.adult.get("/phones")).body.items.filter((phone) => phone.pushRegistered).map(({ id }) => id).sort();
  assert.equal((await registered()).length, 6);

  assert.equal((await phones.out.send("DELETE", "/phone/session")).status, 204);
  assert.equal((await home.adult.send("DELETE", `/phones/${phones.removed.id}`)).status, 204);
  assert.equal((await phones.stopped.send("DELETE", "/phone/session/push")).status, 204);
  await register(await home.as("device"), tokens.moved); // the app is a child's now
  const end = new Date(Math.ceil(Date.now() / 1000 + 3600) * 1000);
  assert.equal((await phones.muted.send("PUT", "/push/mute", { until: end })).status, 200);
  assert.equal(Date.parse((await phones.muted.get("/phone/session")).body.pushMutedUntil), end.getTime());
  assert.deepEqual(await registered(), [phones.muted.id, phones.stays.id].sort());

  const item = await home.ask();
  await apple.to(tokens.stays);
  await home.quiet();
  assert.deepEqual(names.filter((name) => apple.asked.includes(tokens[name])), ["stays"]);
  // A muted phone still takes away what was answered, and hears the next one when the time is over.
  await home.approve(item);
  assert.equal((await apple.to(tokens.muted))[0].type, "background");
  await home.pass(3602);
  await home.ask();
  assert.equal((await apple.to(tokens.muted, 2))[1].type, "alert");
});

test("a busy Apple is asked again, but not about what has left the inbox, and an address it doesn't know is dropped", async () => {
  const home = await family();
  const [busy, gone] = [address(), address()];
  await register(await home.as("phone"), busy);
  await register(await home.as("phone"), gone);
  apple.instead.set(busy, [503, "ServiceUnavailable"]).set(gone, [410, "Unregistered"]);
  const times = (token) => apple.asked.filter((to) => to === token).length;
  const item = await home.ask();
  await until(async () => times(busy) === 1 && (await home.rows("SELECT json_quote(credential) AS json FROM push_address")).length === 1);
  await home.pass(31);
  await until(() => times(busy) === 2);
  // Apple is back, and a parent answers before the first one is tried again.
  apple.instead.delete(busy);
  await home.approve(item);
  await apple.to(busy);
  await home.pass(3600);
  await home.quiet();
  assert.deepEqual((await apple.to(busy)).map(({ type }) => type), ["background"]);
  assert.equal(times(gone), 1);

  // An archived child's things leave the inbox too.
  const next = await home.ask();
  await apple.to(busy, 2);
  const [child] = home.children;
  assert.equal((await home.adult.send("PATCH", `/children/${child}`, { name: "Robin", archived: true, expectedVersion: 1 })).status, 200);
  const last = (await apple.to(busy, 3))[2];
  assert.deepEqual([last.type, last.replaces, last.payload.opencozy.pendingCount], ["background", next, 0]);
});

test("an iPad is woken until it has locked, and nobody wakes one that did", async () => {
  const home = await family();
  const childId = home.children[0];
  const time = `/children/${childId}/screen-time`;
  assert.equal((await home.adult.post(`${time}/grant`, { minutes: 30, startNow: true })).status, 200);
  const [locks, sleeps] = [await home.as("device"), await home.as("device")];
  const [quick, slow] = [address(), address()];
  for (const [ipad, token] of [[locks, quick], [sleeps, slow]]) {
    assert.ok((await ipad.get(time)).body.unlockedUntil);
    await register(ipad, token);
  }
  const { ending } = (await home.adult.post(`${time}/end`, { scope: "now", refund: true })).body.screenTime;
  const lock = async (ipad) => assert.equal((await ipad.post("/device/screen-time/locked", { window: ending.window })).status, 204);
  await apple.to(quick);
  await apple.to(slow);
  await lock(locks);
  // After 15 seconds, after a minute, and then every five.
  let woken = 1;
  for (const seconds of [15, 45, 300, 300]) {
    await home.pass(seconds);
    woken += 1;
    await apple.to(slow, woken);
  }
  assert.equal((await apple.to(quick)).length, 1);
  assert.ok((await apple.to(slow)).every(({ type }) => type === "background"));

  await lock(sleeps);
  await home.pass(300);
  await until(async () => (await home.rows("SELECT json_quote(key) AS json FROM job WHERE kind IN ('wake_ipads', 'send_push')")).length === 0);
  assert.equal((await apple.to(slow)).length, woken);
});

test("a warning that is sent once waits for the end of a mute and for a parent's first phone, while it is true", async () => {
  families += 1;
  const names = ["Olive", "Ash", "Basil"];
  const home = await world.family({ name: "Marmalade House", adults: names.map((name) => [name, `${name}${families}@example.test`.toLowerCase()]), children: ["Robin"] });
  const [quiet, lifted, late] = [address(), address(), address()];
  const phones = await Promise.all(home.adults.map((adult) => home.as("phone", { adult })));
  const mute = async (phone, until) => assert.equal((await phone.send("PUT", "/push/mute", { until })).status, 200);
  const inDays = (days) => new Date(Math.ceil(Date.now() / 1000 + days * 86_400) * 1000);
  await register(phones[0], quiet);
  await register(phones[1], lifted);
  await mute(phones[0], inDays(3));
  await mute(phones[1], inDays(80));
  const [wall, router] = [await home.as("display", { scopes: ["today"] }), await home.as("service", { scopes: ["tv:gate"] })];
  const from = async (ip) => assert.equal((await wall.send("GET", "/today", undefined, { headers: { "CF-Connecting-IP": ip } })).status, 200);
  await from("192.0.2.10");
  assert.equal((await router.get("/tv/allowances")).status, 200);

  // The house is silent, the wall is elsewhere, and backups don't work.
  await home.rows("UPDATE backup SET worked = 0");
  await home.pass(2 * 3600);
  await from("198.51.100.10");
  const held = async () => (await home.rows("SELECT json_quote(key) AS json FROM job WHERE kind = 'send_push' AND tries = 0 AND due > unixepoch() + 86400")).length;
  await until(async () => (await held()) === 6);
  assert.ok(![quiet, lifted].some((token) => apple.asked.includes(token)), "a mute is a mute");

  // Before the mute ends a backup works again, so nobody hears of that any more.
  const stillTrue = ["A wall screen is on another network", `Your home has lost touch with ${APP_NAME}`];
  const heard = async (token) => (await apple.to(token, 2)).map(({ payload }) => payload.aps.alert.title).sort();
  await home.pass(3 * 86_400 + 60);
  assert.deepEqual(await heard(quiet), stillTrue);
  assert.ok(!apple.asked.includes(lifted));
  await mute(phones[1], null);
  assert.deepEqual(await heard(lifted), stillTrue);

  // Weeks later the house is back, and the third parent gets a phone.
  await home.pass(20 * 86_400);
  assert.equal((await router.get("/tv/allowances")).status, 200);
  await register(phones[2], late);
  await register(phones[2], late);
  await apple.to(late);
  await until(async () => (await home.rows("SELECT json_quote(key) AS json FROM job WHERE kind = 'send_push'")).length === 0);
  const titles = (token) => apple.sent.filter(({ to }) => to === token).map(({ payload }) => payload.aps.alert.title);
  assert.deepEqual(titles(late), ["A wall screen is on another network"]);
  assert.deepEqual(titles(quiet).sort(), [...stillTrue, "Your home is back in touch"].sort());
});
