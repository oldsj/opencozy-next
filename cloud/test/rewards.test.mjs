// Spending points: once for each tap, never more than there are, and back once when a parent says no.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { start } from "../local/world.mjs";

const world = await start();
after(() => world.close());

let families = 0;
/** A family whose first child has points to spend. */
async function family(points) {
  const home = await world.family({ name: "Maple House", adults: [["Olive", `rewards${families++}@example.test`]], children: ["Robin", "Wren"] });
  const [parent, wall] = [await home.as("adult"), await home.as("display", { scopes: ["today"] })];
  const [robin] = home.children;
  await parent.made(`/children/${robin}/points`, { points, reason: "To spend" });
  const reward = (body) => parent.made("/rewards", { title: "A game", cost: 10, kind: "item", ...body });
  const redeem = (who, { id }, more) => who.post(`/children/${robin}/redemptions`, { rewardId: id }, more);
  const history = async () => (await parent.get(`/children/${robin}/history`)).body;
  const rows = async () => (await parent.get("/redemptions")).body.redemptions;
  const inbox = async () => (await parent.get("/inbox")).body.items;
  const cancel = ({ id }, expectedVersion) => parent.post(`/redemptions/${id}/cancel`, { expectedVersion });
  const banked = () => home.rows("SELECT json_object('screen', screen, 'left', iif(closed, 0, seconds - used)) AS json FROM credit ORDER BY rowid");
  return { home, parent, wall, robin, reward, redeem, history, rows, inbox, cancel, banked };
}
const refused = (answer, status, code) => assert.deepEqual([answer.status, answer.body.error?.code], [status, code], answer.text);

test("what a child asks for costs its points once, and a no gives them back once", async () => {
  const { parent, wall, reward, redeem, history, rows, inbox } = await family(25);
  const game = await reward();
  // The same tap, sent again while the first is still on its way.
  const taps = await Promise.all([1, 2, 3].map(() => redeem(wall, game, { key: "one-tap" })));
  assert.equal(new Set(taps.map((answer) => answer.text)).size, 1);
  assert.equal(taps[0].body.status, "pending");
  assert.equal((await history()).balance, 15);
  // Two more, and only enough for one.
  const more = await Promise.all([1, 2].map(() => redeem(wall, game)));
  assert.deepEqual(more.map((answer) => answer.status).sort(), [201, 409]);
  refused(more.find((answer) => answer.status === 409), 409, "not_enough_points");
  assert.equal((await history()).balance, 5);

  const [first, second] = await inbox();
  assert.deepEqual([first.kind, first.title, first.points], ["redemption", "A game", 10]);
  refused(await parent.post(`/inbox/${first.id}/answer`, { choice: "1h" }), 422, "not_a_time_request");
  const noes = await Promise.all([1, 2].map(() => parent.post(`/inbox/${first.id}/reject`, { reason: "Not today" })));
  assert.deepEqual(noes.map((answer) => answer.status).sort(), [200, 409]);
  refused(await parent.post(`/inbox/${first.id}/approve`), 409, "already_decided");
  assert.equal((await history()).balance, 15);
  assert.equal((await parent.post(`/inbox/${second.id}/approve`)).status, 200);
  assert.deepEqual(await inbox(), []);
  assert.equal((await history()).balance, 15);
  assert.deepEqual((await rows()).map(({ status, refundedPoints }) => [status, refundedPoints]).sort(), [["approved", 0], ["rejected", 10]]);
});

test("a reward costs what the child saw, or nothing", async () => {
  const { home, parent, wall, robin, reward, history } = await family(60);
  const game = await reward();
  const page = await home.as("device-web", { children: [robin] });
  const ask = (who, expectedCost) => who.post(`/children/${robin}/redemptions`, { rewardId: game.id, expectedCost });
  assert.equal((await ask(wall, 10)).status, 201);
  const edit = { title: "A game", cost: 45, kind: "item", available: true, expectedVersion: 1 };
  assert.equal((await parent.send("PUT", `/rewards/${game.id}`, edit)).status, 200);
  for (const who of [wall, page]) refused(await ask(who, 10), 409, "price_changed");
  assert.equal((await history()).balance, 50);
  assert.equal((await ask(page, 45)).status, 201);
  assert.equal((await history()).balance, 5);
});

test("a reward is given or canceled, not both, and its points come back once", async () => {
  const { parent, reward, redeem, history, rows, cancel } = await family(30);
  const game = await reward();
  for (const _ of [1, 2]) assert.equal((await redeem(parent, game)).body.status, "approved");
  const [given, dropped] = await rows();
  const give = (expectedVersion) => parent.post(`/redemptions/${given.id}/fulfil`, { expectedVersion });
  refused(await give(7), 409, "version_conflict");
  assert.equal((await give(1)).body.status, "fulfilled");
  refused(await give(2), 409, "not_approved");
  refused(await cancel(given, 2), 409, "not_cancellable");
  const both = await Promise.all([1, 2].map(() => cancel(dropped, 1)));
  assert.deepEqual(both.map((answer) => answer.status).sort(), [200, 409]);
  refused(await cancel(dropped, 2), 409, "not_cancellable");
  assert.equal((await history()).balance, 20);
});

test("screen time is banked at once, and canceling it takes it all back", async () => {
  const { parent, wall, reward, redeem, history, rows, cancel, banked } = await family(40);
  const [ipad, tv] = [await reward({ kind: "screen_time", minutes: 20 }), await reward({ kind: "screen_time", minutes: 30, target: "tv" })];
  assert.equal((await redeem(wall, ipad)).body.status, "fulfilled");
  await redeem(wall, tv);
  assert.deepEqual(await banked(), [{ screen: "ipad", left: 1200 }, { screen: "tv", left: 1800 }]);
  for (const row of await rows()) {
    assert.deepEqual([row.usedMinutes, row.cancellable], [0, true]);
    assert.equal((await cancel(row, 1)).body.refundedPoints, 10);
    refused(await cancel(row, 2), 409, "not_cancellable");
  }
  assert.deepEqual((await banked()).map((one) => one.left), [0, 0]);
  assert.equal((await history()).balance, 40);

  // What a reward turns into later changes nothing about what was bought.
  await redeem(wall, ipad);
  const edit = { title: "More", cost: 1, kind: "item", available: false, expectedVersion: 1 };
  refused(await parent.send("PUT", `/rewards/${ipad.id}`, { ...edit, minutes: 5 }), 422, "minutes_mismatch");
  refused(await parent.send("PUT", `/rewards/${ipad.id}`, { ...edit, target: "tv" }), 422, "target_mismatch");
  assert.equal((await parent.send("PUT", `/rewards/${ipad.id}`, edit)).body.minutes, undefined);
  const [bought] = await rows();
  assert.deepEqual([bought.minutes, bought.cost, bought.title], [20, 10, "A game"]);
  refused(await redeem(wall, ipad), 409, "reward_unavailable");
  assert.equal((await parent.send("DELETE", `/rewards/${ipad.id}`)).status, 204);
  refused(await redeem(wall, ipad), 404, "not_found");
});
