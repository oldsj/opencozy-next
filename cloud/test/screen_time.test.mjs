// iPad time: what is started is used once, and what a parent ends comes back once, and only when no iPad is
// open for it any more. `home.pass` moves the clock, and real seconds pass too, so times are compared roughly.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { start } from "../local/world.mjs";

const world = await start();
after(() => world.close());
const MINUTE = 60;
const about = (actual, minutes, why) => assert.ok(Math.abs(actual - minutes * MINUTE) < 50, `${why ?? "seconds"}: ${actual}, not about ${minutes} minutes`);
const refused = (answer, status, code) => assert.deepEqual([answer.status, answer.body.error?.code], [status, code], answer.text);

let families = 0;
/** A family whose first child, Robin, has this many iPads. */
async function family(iPads) {
  const home = await world.family({ name: "Maple House", adults: [["Olive", `time${families++}@example.test`]], children: ["Robin", "Wren"] });
  const [robin, wren] = home.children;
  const parent = await home.as("adult");
  const of = (childId) => `/children/${childId}/screen-time`;
  const all = await Promise.all(Array.from({ length: iPads }, () => home.as("device")));
  const devices = all.map((ipad) => ({
    ...ipad,
    /** Asks for the child's time, as each sync does. */
    sync: async (childId = robin) => (await ipad.get(of(childId))).body,
    lock: async (window) => assert.equal((await ipad.post("/device/screen-time/locked", { window })).status, 204),
  }));
  const now = async () => (await parent.get(of(robin))).body;
  const grant = (minutes, startNow = false) => parent.post(`${of(robin)}/grant`, { minutes, startNow });
  const spend = (who, minutes, more) => who.post(`${of(robin)}/spend`, { minutes }, more);
  const end = async (scope = "now", refund = true) => {
    const answer = await parent.post(`${of(robin)}/end`, { scope, refund });
    assert.equal(answer.status, 200, answer.text);
    return answer.body;
  };
  return { home, robin, wren, parent, devices, now, grant, spend, end };
}

test("a tap starts time once, and a child only within their hours", async () => {
  const { robin, parent, devices, now, grant, spend } = await family(1);
  const [ipad] = devices;
  await grant(60);
  const twice = await Promise.all([1, 2].map(() => spend(ipad, 20, { key: "one-tap" })));
  assert.deepEqual(twice.map(({ status }) => status), [200, 200]);
  let time = await now();
  assert.deepEqual([time.bankedSeconds, time.windows.length], [40 * MINUTE, 1]);

  // An hour that is far from now, on both kinds of days.
  const hour = Number(new Date().toLocaleString("en-US", { hour: "2-digit", hourCycle: "h23", timeZone: "America/New_York" }));
  const far = hour < 12 ? { start: "20:00", end: "21:00" } : { start: "03:00", end: "04:00" };
  const hours = (allowedHours) => parent.send("PUT", `/children/${robin}/allowed-hours`, { allowedHours });
  assert.equal((await hours({ schoolNight: far, weekend: far })).status, 200);
  refused(await hours({ schoolNight: far, weekend: { start: far.end, end: far.start } }), 422, "invalid_hours");
  refused(await spend(ipad, 20), 409, "outside_hours");
  assert.equal((await spend(parent, 20)).status, 200, "a parent isn't held to them");
  time = await now();
  assert.deepEqual([time.bankedSeconds, time.windows.length, time.hoursNow.open], [20 * MINUTE, 2, false]);
});

test("time that a parent ends comes back once, when the last iPad that was told of it has locked", async () => {
  const { home, devices, now, grant, spend, end } = await family(3); // the third one never asks
  const [one, two] = devices;
  await grant(60, true);
  for (const ipad of [one, two]) assert.ok((await ipad.sync()).unlockedUntil);
  await home.pass(10 * MINUTE);
  const ended = await end();
  about(ended.refundedSeconds, 50);
  const { window } = ended.screenTime.ending;

  for (const _ of [1, 2]) {
    const heard = await one.sync();
    assert.deepEqual([heard.unlockedUntil, heard.ending?.window], [undefined, window]);
    await one.lock(window);
    assert.equal((await now()).bankedSeconds, 0, "the second iPad is still open");
  }
  refused(await grant(5, true), 409, "waiting_for_ipad");

  await home.pass(10 * MINUTE);
  await two.sync();
  await two.lock(window);
  const { bankedSeconds, ending, windows } = await now();
  about(bankedSeconds, 40, "less what ran until the second one locked");
  assert.deepEqual([ending, windows], [undefined, []]);
  for (const ipad of [one, two]) await ipad.lock(window);
  assert.equal((await now()).bankedSeconds, bankedSeconds, "said again");
  assert.equal((await spend(one, 5)).status, 200);
});

test("time runs out where nobody says that it stopped, and what is queued comes back by itself", async () => {
  const { home, devices, now, grant, end } = await family(1);
  const [ipad] = devices;
  await grant(30, true);
  await grant(30, true);
  await ipad.sync();
  const { screenTime, keptUntil, refundedSeconds } = await end("queued");
  assert.deepEqual([refundedSeconds, screenTime.bankedSeconds], [30 * MINUTE, 0]);
  const heard = await ipad.sync();
  assert.equal(heard.unlockedUntil, keptUntil);
  await ipad.lock(heard.ending.window);
  assert.equal((await now()).bankedSeconds, 30 * MINUTE);

  // It is offline from here on, and open until the first half hour is over.
  const { ending } = (await end()).screenTime;
  await home.pass(31 * MINUTE);
  await ipad.lock(ending.window);
  const later = await now();
  assert.deepEqual([later.bankedSeconds, later.ending, later.unlockedUntil], [30 * MINUTE, undefined, undefined]);
});

test("an iPad that was removed may still be open, and one that got another child isn't", async () => {
  const { home, wren, parent, devices, now, grant, end } = await family(2);
  const [gone, given] = devices;
  await grant(30, true);
  for (const ipad of [gone, given]) await ipad.sync();
  assert.equal((await parent.send("DELETE", `/devices/${gone.id}`)).status, 204);
  assert.equal((await parent.send("PATCH", `/devices/${given.id}`, { childId: wren })).status, 200);
  await end();
  await given.sync(wren); // it has locked by then
  assert.equal((await now()).bankedSeconds, 0);
  await home.pass(31 * MINUTE);

  const fresh = await home.as("device");
  await grant(30, true);
  await fresh.get(`/children/${home.children[0]}/screen-time`);
  await parent.send("PATCH", `/devices/${fresh.id}`, { childId: wren });
  await end();
  assert.equal((await now()).bankedSeconds, 0, "it hasn't heard yet");
  await fresh.get(`/children/${wren}/screen-time`);
  about((await now()).bankedSeconds, 30);
});

test("canceling a reward gives points back only for time that can't be used any more", async () => {
  const { home, robin, parent, devices, now, spend, end } = await family(1);
  const [ipad] = devices;
  await parent.made(`/children/${robin}/points`, { points: 60, reason: "To spend" });
  const reward = await parent.made("/rewards", { title: "Half an hour", cost: 30, kind: "screen_time", minutes: 30 });
  const buy = async () => (await parent.made(`/children/${robin}/redemptions`, { rewardId: reward.id })).id;
  const cancel = (id) => parent.post(`/redemptions/${id}/cancel`, { expectedVersion: 1 });
  const points = async () => (await parent.get(`/children/${robin}/history`)).body.balance;

  const first = await buy();
  await spend(ipad, 20);
  await ipad.sync();
  await home.pass(5 * MINUTE);
  assert.equal((await cancel(first)).status, 200);
  assert.equal(await points(), 40, "a third of it was never started");
  assert.ok((await now()).unlockedUntil, "what was started runs on");
  await end(); // nothing comes back to a canceled reward
  await ipad.lock((await ipad.sync()).ending.window);
  assert.equal((await now()).bankedSeconds, 0);

  const second = await buy();
  await spend(ipad, 30);
  await ipad.sync();
  await home.pass(15 * MINUTE);
  await end();
  refused(await cancel(second), 409, "waiting_for_ipad");
  await ipad.lock((await ipad.sync()).ending.window);
  assert.equal((await cancel(second)).status, 200);
  const back = (await points()) - 10;
  assert.ok(back >= 14 && back <= 15, `half of it was used: ${back}`);
});

test("one yes gives the time asked for, once", async () => {
  const { robin, parent, devices, now } = await family(1);
  const [ipad] = devices;
  const ask = () => ipad.post(`/children/${robin}/time-requests`);
  const asked = await ask();
  assert.equal(asked.status, 201, asked.text);
  assert.deepEqual([(await ask()).status, (await ask()).body.id], [200, asked.body.id]);
  const { items } = (await parent.get("/inbox")).body;
  assert.deepEqual(items.map(({ id, kind }) => [id, kind]), [[asked.body.id, "time_request"]]);

  const answer = (id, choice) => parent.post(`/inbox/${id}/answer`, { choice });
  refused(await parent.post(`/inbox/${asked.body.id}/approve`), 422, "choice_required");
  const both = await Promise.all([answer(asked.body.id, "30min"), answer(asked.body.id, "1h")]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 409]);
  const time = await now();
  assert.deepEqual([time.windows.length, time.bankedSeconds, time.timeRequest.state], [1, 0, "approved"]);
  assert.equal(time.unlockedUntil, time.timeRequest.grantedUntil);

  const next = (await ask()).body.id;
  assert.equal((await answer(next, "no")).body.state, "rejected");
  refused(await ask(), 409, "asked_too_soon");
  assert.equal((await now()).windows.length, 1);
});
