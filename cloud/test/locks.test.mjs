// Whether a child's device is locked, as it says itself: what parents see and hear, and when it is asked.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import * as apple from "../local/outside/apple.mjs";
import { start } from "../local/world.mjs";

const world = await start();
after(() => world.close());

const MINUTE = 60;
const NOT_LOCKED = "A child’s iPad isn’t locked";
const LATE = "A child’s iPad locked too late";

async function family() {
  const home = await world.family({ name: "Maple House", adults: [["olive", `olive-${crypto.randomUUID()}@example.test`]], children: ["Robin"] });
  const [adult, phone, ipad] = [await home.as("adult"), await home.as("phone"), await home.as("device")];
  const tokens = { phone: randomBytes(32).toString("hex"), ipad: randomBytes(32).toString("hex") };
  const register = async (who, path, token) => assert.equal((await who.send("PUT", path, { token, environment: "production" })).status, 200);
  await register(phone, "/phone/session/push", tokens.phone);
  await register(ipad, "/device/push", tokens.ipad);
  const settled = async () => {
    const due = "SELECT json_quote(key) AS json FROM job WHERE kind IN ('send_push', 'watch_lock') AND due <= unixepoch() + (SELECT seconds FROM clock)";
    for (const end = Date.now() + 10_000; (await home.rows(due)).length > 0; await wait(20)) assert.ok(Date.now() < end, "it still has something to say");
  };
  const go = home.pass;
  return Object.assign(home, {
    adult,
    ipad,
    says: async (body, status = 204) => assert.equal((await ipad.send("PUT", "/device/lock", body)).status, status),
    pass: async (seconds) => {
      await settled();
      await go(seconds);
      await settled();
    },
    lock: async () => (await adult.get("/devices")).body.devices.find(({ id }) => id === ipad.id).lock,
    heard: () => apple.sent.filter(({ to }) => to === tokens.phone).map(({ payload }) => payload.aps.alert.title),
    asked: () => apple.sent.filter(({ to, type }) => to === tokens.ipad && type === "background").length,
  });
}

test("parents hear once that nothing is locked, and not while a device is being set up", async () => {
  const home = await family();
  assert.equal(await home.lock(), undefined);
  await home.says({ state: "needs_apps" });
  await home.pass(5 * MINUTE);
  await home.says({ state: "locked" });
  await home.pass(20 * MINUTE);
  assert.deepEqual([home.heard(), (await home.lock()).state], [[], "locked"]);

  await home.says({ state: "no_permission" });
  assert.equal((await home.lock()).state, "no_permission", "it shows at once");
  await home.pass(9 * MINUTE);
  assert.deepEqual(home.heard(), []);
  await home.pass(2 * MINUTE);
  await home.says({ state: "needs_apps" }); // the permission is back
  await home.pass(60 * MINUTE);
  assert.deepEqual([home.heard(), (await home.lock()).state], [[NOT_LOCKED], "needs_apps"]);

  await home.says({ state: "locked" });
  await home.says({ state: "no_permission" });
  await home.pass(11 * MINUTE);
  assert.deepEqual(home.heard(), [NOT_LOCKED, NOT_LOCKED]);
});

test("a parent sees whether the child has time for it, and the device is asked when that is over", async () => {
  const home = await family();
  const state = async () => (await home.lock()).state;
  await home.says({ state: "open", openSeconds: 30 * MINUTE });
  assert.equal(await state(), "open_without_time");
  await home.says({ state: "open", openSeconds: 30 * MINUTE, byParent: true });
  assert.equal(await state(), "open_by_parent");
  await home.adult.post(`/children/${home.children[0]}/screen-time/grant`, { minutes: 30, startNow: true });
  await home.says({ state: "open", openSeconds: 30 * MINUTE });
  assert.equal(await state(), "open");

  await home.pass(29 * MINUTE);
  const before = home.asked();
  await home.pass(MINUTE + 5);
  assert.deepEqual([await state(), home.asked()], ["unheard", before]);
  for (const [minutes, times] of [[1, 1], [5, 2], [30, 3], [120, 3]]) {
    await home.pass(minutes * MINUTE);
    assert.equal(home.asked(), before + times);
  }
  await home.says({ state: "locked" });
  assert.deepEqual([await state(), home.heard()], ["locked", []]);
});

test("parents hear that it locked late, once, and see it for a week", async () => {
  const home = await family();
  const late = { overSecondsAgo: 40 * MINUTE, lockedSecondsAgo: 0 };
  await home.says({ state: "locked", late });
  await home.says({ state: "locked", late: { ...late, overSecondsAgo: late.overSecondsAgo + 3 } }); // the answer was lost
  await home.pass(MINUTE);
  const shown = (await home.lock()).late;
  assert.ok(Math.abs(Date.parse(shown.lockedAt) - Date.parse(shown.overAt) - 40 * MINUTE * 1000) < 5000);
  assert.deepEqual(home.heard(), [LATE]);
  await home.pass(8 * 24 * 60 * MINUTE);
  assert.equal((await (await home.as("adult")).get("/devices")).body.devices.find(({ id }) => id === home.ipad.id).lock.late, undefined);
  assert.ok(!/maple|robin|olive/i.test(JSON.stringify(apple.sent.map(({ payload }) => payload))));
});

test("open needs its end, and only open has one", async () => {
  const home = await family();
  await home.says({ state: "open" }, 400);
  await home.says({ state: "locked", openSeconds: 60 }, 400);
  assert.equal(await home.lock(), undefined);
});
