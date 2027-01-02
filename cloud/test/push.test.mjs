// Notifications: who gets them, that they say nothing about anybody, and that addresses stay secret.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { house } from "../local/house.mjs";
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
async function family(adults = ["Olive", "Ash"], children = ["Robin"]) {
  families += 1;
  const home = await world.family({ name: "Marmalade House", adults: adults.map((name) => [name, `${name}${families}@example.test`.toLowerCase()]), children });
  const adult = await home.as("adult");
  const wall = await home.as("display", { scopes: ["today"] });
  /** A child finishes something, and it waits for a parent: its ID in the inbox. */
  home.ask = async () => {
    const chore = await adult.made("/chores", { childId: home.children[0], title: "Feed Biscuit", points: 3 });
    assert.equal((await wall.post(`/today/chores/${chore.id}/complete`)).status, 200);
    return (await adult.get("/inbox")).body.items.at(-1).id;
  };
  home.approve = async (item) => assert.equal((await adult.post(`/inbox/${item}/approve`)).status, 200);
  /** Every notification was sent or given up, and no other job is due or at work that could still make one. */
  const busy = "kind = 'send_push' OR tries > 0 OR due <= unixepoch() + (SELECT seconds FROM clock)";
  home.quiet = () => until(async () => (await home.rows(`SELECT json_quote(kind) AS json FROM job WHERE ${busy}`)).length === 0);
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
        aps: { alert: { title: "A chore waits for your OK", body: `Open ${APP_NAME} to see it.` }, sound: "default", badge: 1, "thread-id": "opencozy-approvals", "mutable-content": 1 },
        opencozy: { type: "approval.pending", itemId: item, kind: "completion", pendingCount: 1 },
      },
    });
    assert.ok(end > Date.now() / 1000);
  }
  await home.approve(item);
  const [, second] = await apple.to(olive, 2);
  assert.deepEqual([second.type, second.payload], ["background", { aps: { "content-available": 1 }, opencozy: { type: "approval.resolved", itemId: item, pendingCount: 0 } }]);
  await home.quiet();
  assert.ok(!apple.asked.includes(kid), "a child's device hears nothing of it");
  // In the database nothing can be read that would let somebody else send.
  const all = JSON.stringify(await home.everything());
  assert.ok(![olive, ash, kid, "eyJ"].some((secret) => all.includes(secret)));
});

/** The kinds of news in the server's own list, as a job has them. */
const source = readFileSync(new URL("../crates/worker/src/household/push.rs", import.meta.url), "utf8");
const kinds = (list) => {
  const [, body] = new RegExp(`pub enum ${list} \\{\n(.*?)\n\\}`, "s").exec(source);
  return [...body.matchAll(/^ {4}([A-Z]\w*)/gm)].map(([, kind]) => kind.replace(/\B[A-Z]/g, "_$&").toLowerCase());
};

test("no kind of news tells Apple or the log who or what it is about", async () => {
  const names = /marmalade|olivetta|ashlyn|robinetta|wrenford|quincunx|zanzibar|biscuit|pancake/i;
  const home = await family(["Olivetta", "Ashlyn"], ["Robinetta", "Wrenford"]);
  const [robin, wren] = home.children;
  const { adult } = home;
  const [phone, wall, robins, wrens] = await Promise.all([
    home.as("phone"), home.as("display", { scopes: ["today", "redeem"], label: "Zanzibar wall" }),
    ...home.children.map((child) => home.as("device", { children: [child], label: "Zanzibar iPad" })),
  ]);
  // Everything that somebody can hear about is true in this family.
  const chore = await adult.made("/chores", { childId: robin, title: "Feed Biscuit", points: 3 });
  assert.equal((await wall.post(`/today/chores/${chore.id}/complete`)).status, 200);
  const { id: rewardId } = await adult.made("/rewards", { title: "Pancake picnic", cost: 5, kind: "item" });
  await adult.made(`/children/${robin}/points`, { points: 5, reason: "Biscuit again" });
  assert.equal((await wall.post(`/children/${robin}/redemptions`, { rewardId })).status, 201);
  assert.equal((await robins.post(`/children/${robin}/time-requests`)).status, 201);
  assert.equal((await adult.post(`/children/${robin}/screen-time/grant`, { minutes: 30, startNow: true })).status, 200);
  for (const [child, minutes] of [[robin, 5], [wren, 60]]) assert.equal((await adult.post(`/children/${child}/screen-time/grant`, { minutes, target: "tv" })).status, 200);
  const [den, attic] = [await adult.made("/tvs", { name: "Quincunx TV" }), await adult.made("/tvs", { name: "Zanzibar TV" })];
  await (await house(home)).online();
  for (const tv of [den, attic]) assert.equal((await adult.post(`/tvs/${tv.id}/ask`)).status, 200);
  const session = (await robins.post(`/children/${robin}/tv/watch`, { tvId: den.id })).body.id;
  const { items, tvs } = (await adult.get("/inbox")).body;
  assert.equal(items.length, 3);
  const question = tvs.tvs[0].prompt.id;
  // A parent ended Wren's time, and the iPad hasn't heard of it.
  assert.equal((await adult.post(`/children/${wren}/screen-time/grant`, { minutes: 30, startNow: true })).status, 200);
  assert.ok((await wrens.get(`/children/${wren}/screen-time`)).body.unlockedUntil);
  assert.equal((await adult.post(`/children/${wren}/screen-time/end`, { scope: "now", refund: true })).status, 200);
  await home.quiet();
  const tokens = new Map([[phone, address()], [robins, address()], [wrens, address()]]);
  for (const [caller, token] of tokens) await register(caller, token);
  for (const sql of [
    "UPDATE house SET told = 1", "UPDATE backup SET told = 1", "DELETE FROM job WHERE kind = 'wake_ipads'",
    `INSERT INTO device_lock (device, state, since, by_parent) VALUES ('${robins.id}', 'no_permission', 1, 0)`,
    ...["phones_app", "sign_in"].map((thing) => `REPLACE INTO ending (credential, thing, at) VALUES ('${phone.id}', '${thing}', unixepoch() + 86400)`),
    `REPLACE INTO ending (credential, thing, at) VALUES ('${robins.id}', 'childs_app', unixepoch() + 86400)`,
  ]) await home.rows(sql);
  const about = {
    asked: [...items.map(({ id }) => id), question], asked_quietly: [question], answered: [question], watches_own: [session],
    device_silent: [robins.id], not_locked: [robins.id], locked_late: [robins.id], wall_moved: [wall.id],
    house_silent: [], house_back: [], backup_failed: [], parent_added: [home.adults[1]], google_refused: [question],
    ends: [["phones_app", phone.id], ["sign_in", phone.id], ["childs_app", robins.id]],
  };
  const forChild = { tv_ending: [robin, session], tv_asks: [wren, question], time_given: [robin], time_refused: [robin], time_over: [wren], later_time_over: [wren], still_over: [wren, 1], time_up: [wren] };
  // A new kind has to come here first.
  assert.deepEqual(Object.keys(about).sort(), kinds("What").filter((kind) => kind !== "child").sort());
  assert.deepEqual(Object.keys(forChild).sort(), kinds("ForChild").sort());

  const news = Object.entries(about).flatMap(([kind, ids]) => (ids.length ? ids.map((id) => [phone, { [kind]: id }]) : [[phone, kind]]));
  for (const [kind, [child, id]] of Object.entries(forChild)) news.unshift([child === robin ? robins : wrens, { child: [child, id ? { [kind]: id } : kind] }]);
  for (const [to, what] of news) {
    const before = apple.sent.length;
    const key = JSON.stringify({ to: to.id, what, at: Math.floor(Date.now() / 1000) });
    await home.rows(`INSERT INTO job (kind, key, due) VALUES ('send_push', '${key}', unixepoch())`);
    await home.pass(1);
    await home.quiet();
    assert.deepEqual(apple.sent.slice(before).map(({ to }) => to), [tokens.get(to)], `${JSON.stringify(what)} is sent`);
  }
  const sent = JSON.stringify(apple.sent);
  assert.doesNotMatch(sent, names);
  assert.doesNotMatch(world.log().join("\n"), names);
  // Only what a phone asks about is for it to change, and what locks a child's iPad.
  const changed = apple.sent.filter(({ payload }) => payload.aps["mutable-content"]);
  const locks = changed.filter(({ payload }) => payload.opencozy.over);
  assert.deepEqual(locks.map(({ to }) => to), Array(3).fill(tokens.get(wrens)));
  assert.ok(changed.length > locks.length && changed.every((one) => locks.includes(one) || one.payload.opencozy.itemId));
});

test("a parent's phone hears what it is about, of its own family and until it is answered", async () => {
  const [home, other] = [await family(), await family()];
  const [robin] = home.children;
  const [phone, stranger, ipad] = [await home.as("phone"), await other.as("phone"), await home.as("device")];
  const says = async (id, caller = phone) => {
    const { status, body } = await caller.get(`/phone/notifications/${id}`);
    return status === 200 ? { ...body, buttons: body.buttons.map(({ does, childId }) => (childId ? [does, childId] : does)) } : status;
  };
  const chore = await home.ask();
  assert.deepEqual(await says(chore), { title: "Robin finished Feed Biscuit", text: "3 points · waiting for your OK", buttons: ["approve", "send_back"] });
  const asked = (await ipad.made(`/children/${robin}/time-requests`, {})).id;
  assert.deepEqual((await says(asked)).buttons, ["time_30min", "time_1h", "time_all_day", "time_no"]);
  const tv = await home.adult.made("/tvs", { name: "Den TV" });
  await (await house(home)).online();
  await home.adult.post(`/tvs/${tv.id}/ask`);
  const question = (await home.adult.get("/inbox")).body.tvs.tvs[0].prompt.id;
  assert.deepEqual((await says(question)).buttons, ["watch_parents", "watch_not_now"], "Robin has no TV time");
  await home.adult.post(`/children/${robin}/screen-time/grant`, { minutes: 20, target: "tv" });
  assert.deepEqual((await says(question)).buttons, ["watch_parents", ["watch_child", robin], "watch_not_now"]);
  for (const id of [chore, asked, question]) assert.equal(await says(id, stranger), 404);

  const session = (await ipad.post(`/children/${robin}/tv/watch`, { tvId: tv.id })).body.id;
  assert.deepEqual(await says(session), { title: "Robin started watching Den TV", text: "20 min of their TV time", buttons: [] });
  assert.equal(await says(session, stranger), 404);
  await home.approve(chore);
  await home.adult.post(`/inbox/${asked}/answer`, { choice: "no" });
  await home.adult.post(`/tvs/${tv.id}/done`);
  for (const id of [chore, asked, question, session]) assert.equal(await says(id), 404, "it was answered, or is over");
});

test("a child hears on their own devices that a TV is on, and once that five minutes are left", async () => {
  const home = await family(["Olive"], ["Robin", "Wren"]);
  const [robin, wren] = home.children;
  const [adult, phone, robins, wrens] = [home.adult, await home.as("phone"), await home.as("device", { children: [robin] }), await home.as("device", { children: [wren] })];
  const [parents, own, others] = [address(), address(), address()];
  for (const [caller, token] of [[phone, parents], [robins, own], [wrens, others]]) await register(caller, token);
  const tv = await adult.made("/tvs", { name: "Den TV" });
  const at = await house(home);
  await at.online();
  const give = async (minutes) => assert.equal((await adult.post(`/children/${robin}/screen-time/grant`, { minutes, target: "tv" })).status, 200);
  const pass = async (seconds) => {
    for (let left = seconds; left > 0; left -= 200) {
      await home.pass(Math.min(left, 200));
      await at.online(); // or their time would end
    }
    await home.quiet();
  };
  const alerts = (token) => apple.sent.filter(({ to, type }) => to === token && type === "alert").map(({ payload }) => payload.aps);
  const warnings = () => alerts(own).filter(({ alert }) => alert.title === "5 minutes of TV time left").length;
  const watch = async () => {
    await at.power(tv.key, "playing");
    await home.quiet(); // or nobody hears of a question that is answered at once
    assert.equal((await robins.post(`/children/${robin}/tv/watch`, { tvId: tv.id })).status, 200);
  };
  const stop = () => at.power(tv.key, "off");

  // Nobody has time, so the parents have to answer. Then Robin can, and they hear it without a sound.
  await at.power(tv.key, "playing");
  await home.quiet();
  await stop();
  await give(20);
  await watch();
  await home.quiet();
  const [loud, quiet, started] = alerts(parents);
  assert.deepEqual([loud.sound, loud["interruption-level"]], ["default", undefined]);
  assert.deepEqual([quiet.sound, quiet["interruption-level"]], [undefined, "passive"]);
  assert.equal(started.alert.title, "TV time has started");
  assert.deepEqual(alerts(own).map(({ alert }) => alert.title), ["A TV is on"]);

  // More time meanwhile: the warning comes later, and once.
  await pass(600);
  await give(10);
  await pass(500);
  assert.equal(warnings(), 0);
  await pass(420);
  assert.equal(warnings(), 1);
  await give(10);
  await pass(600);
  assert.equal(warnings(), 1);
  await stop();

  // Not when it was ended before, and not when it was shorter.
  await pass(3600);
  await give(10);
  await watch();
  await pass(200);
  await stop();
  await pass(600);
  const { tvSecondsRemaining } = (await adult.get("/tvs")).body.children.find(({ childId }) => childId === robin);
  assert.ok(tvSecondsRemaining > 300);
  await pass(1);
  await watch();
  await pass(tvSecondsRemaining - 290);
  assert.equal(warnings(), 2, "it was longer than five minutes again");
  await stop();
  await watch();
  await pass(100);
  assert.equal(warnings(), 2);
  assert.deepEqual(alerts(others), []);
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
  await apple.to(quick, 2);
  await apple.to(slow, 2);
  // One of the two is for the child to read. It wakes the app as well.
  const silent = (token) => apple.sent.filter(({ to, type }) => to === token && type === "background").length;
  const [read] = apple.sent.filter(({ to, type }) => to === slow && type === "alert");
  assert.deepEqual([read.payload.aps.alert.title, read.payload.aps["content-available"]], ["iPad time is over", 1]);
  const { over } = read.payload.opencozy;
  assert.ok(read.payload.aps["mutable-content"] === 1 && Math.abs(Date.now() / 1000 - over) < 60);
  await lock(locks);
  // After 15 seconds, after a minute, and then every five.
  let woken = 1;
  for (const seconds of [15, 45, 300, 300]) {
    await home.pass(seconds);
    woken += 1;
    await until(() => silent(slow) >= woken);
  }
  assert.equal(silent(quick), 1);

  await lock(sleeps);
  await home.pass(300);
  await until(async () => (await home.rows("SELECT json_quote(key) AS json FROM job WHERE kind IN ('wake_ipads', 'send_push')")).length === 0);
  assert.equal(silent(slow), woken);
  // After the second and the third it was shown again, without a sound and in place of the first: the app may have been
  // swiped away. Not after the last one, because by then it had locked.
  const again = (await apple.to(slow)).filter((one) => one.type === "alert" && one !== read);
  assert.equal((await apple.to(slow)).length, woken + 1 + again.length);
  assert.deepEqual(again.map(({ replaces, payload: { aps, opencozy } }) => [replaces, aps.alert, aps.sound, aps["interruption-level"], aps["mutable-content"], opencozy]),
    Array(2).fill([read.replaces, read.payload.aps.alert, undefined, "passive", 1, { type: "sync", over }]));

  // Two parents end it before an iPad has locked: both times the child reads the same.
  assert.equal((await home.adult.post(`${time}/grant`, { minutes: 30, startNow: true })).status, 200);
  assert.ok((await sleeps.get(time)).body.unlockedUntil);
  for (const _ of ["Olive", "Ash"]) {
    assert.equal((await home.adult.post(`${time}/end`, { scope: "now", refund: true })).status, 200);
    await home.pass(1);
    await home.quiet();
  }
  const titles = apple.sent.filter(({ to, type, payload }) => to === slow && type === "alert" && payload.aps.sound).map(({ payload }) => payload.aps.alert.title);
  assert.deepEqual(titles, Array(3).fill("iPad time is over"));
});

test("when iPad time runs out the child's own devices hear it once, without a sound, and not if there is time again", async () => {
  const home = await family(["Olive"], ["Robin", "Wren"]);
  const [robin, wren] = home.children;
  const [ipad, moved] = [await home.as("device", { children: [robin] }), await home.as("device", { children: [robin] })];
  const [own, others] = [address(), address()];
  await register(ipad, own);
  await register(moved, others);
  const shown = (token) => apple.sent.filter(({ to, type }) => to === token && type === "alert");
  const pass = async (seconds) => {
    await home.quiet();
    await home.pass(seconds);
    await home.quiet();
  };
  const give = async () => assert.equal((await home.adult.post(`/children/${robin}/screen-time/grant`, { minutes: 10, startNow: true })).status, 200);
  await give();
  const ends = Date.parse((await ipad.get(`/children/${robin}/screen-time`)).body.unlockedUntil) / 1000;
  // More time before the end moves it.
  await pass(300);
  await give();
  await pass(320);
  assert.deepEqual(shown(own), []);
  assert.equal((await home.adult.send("PATCH", `/devices/${moved.id}`, { childId: wren })).status, 200);
  await pass(600);
  const [{ until: _, ...one }, ...more] = shown(own);
  assert.deepEqual(one, {
    to: own, sandbox: false, type: "alert", replaces: "time",
    payload: {
      aps: { "content-available": 1, "mutable-content": 1, "interruption-level": "passive", alert: { title: "iPad time is over", body: `Open ${APP_NAME} to see how to get more.` } },
      opencozy: { type: "sync", over: ends + 600 },
    },
  });
  assert.deepEqual([more, shown(others)], [[], []], "once, and not on an iPad that is another child's now");

  // Time that is given just after the end: what was on its way is dropped.
  await give();
  await pass(590);
  apple.instead.set(own, [503, "ServiceUnavailable"]);
  const tried = apple.asked.filter((to) => to === own).length;
  await home.pass(20);
  await until(() => apple.asked.filter((to) => to === own).length > tried);
  await give();
  apple.instead.delete(own);
  await home.pass(60);
  await home.quiet();
  assert.equal(shown(own).length, 1);
});

test("the end of iPad time is told once for each end, also when time is saved up just then", async () => {
  const home = await family(["Olive"]);
  const time = `/children/${home.children[0]}/screen-time`;
  const [ipad, own] = [await home.as("device"), address()];
  await register(ipad, own);
  const give = async (startNow) => assert.equal((await home.adult.post(`${time}/grant`, { minutes: 10, startNow })).status, 200);
  const runsUntil = async () => Date.parse((await ipad.get(time)).body.unlockedUntil) / 1000;
  const told = () => apple.sent.filter(({ to, payload }) => to === own && payload.aps.alert?.body.startsWith("Open ")).map(({ payload }) => payload.opencozy.over);
  const pass = async (seconds) => {
    await home.quiet();
    await home.pass(seconds);
    await home.quiet();
  };
  await give(true);
  const ends = [await runsUntil()];
  // A minute between the end and the notification, because this test isn't always done within five seconds.
  await home.rows("UPDATE job SET due = due + 60 WHERE kind = 'time_up'");
  await pass(602);
  assert.deepEqual(told(), []);
  await give(false);
  await pass(70);
  assert.deepEqual(told(), ends);

  // A parent ends the second of two, and the iPad never says that it has heard: it is open until that would have ended.
  await give(true);
  const first = await runsUntil();
  await give(true);
  ends.push(first, await runsUntil());
  assert.equal((await home.adult.post(`${time}/end`, { scope: "queued", refund: true })).status, 200);
  await home.rows("DELETE FROM job WHERE kind = 'wake_ipads'"); // those have their own test
  await pass(610);
  assert.deepEqual(told(), ends.slice(0, 2));
  await pass(600);
  await pass(600);
  assert.deepEqual(told(), ends);
});

test("a warning that is sent once waits for the end of a mute and for a parent's first phone, while it is true", async () => {
  const home = await family(["Olive", "Ash", "Basil"]);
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
