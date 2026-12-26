// Points from learning apps: only what a parent's rule allows, and once for each event.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { caller, start } from "../local/world.mjs";

const world = await start();
after(() => world.close());

const said = (answer) => [answer.status, answer.body?.error?.code];
let families = 0;
/** A family with a rule (5 points for a house, 10 a day), an account for each of its two children, and a key for the first one. */
async function family() {
  const home = await world.family({ name: "Maple House", adults: [["Olive", `olive${++families}@example.test`]], children: ["Robin", "Wren"], zone: "Pacific/Auckland" });
  const adult = await home.as("adult");
  const rule = await adult.made("/learning/rules", { activityKey: "build_house", points: 5, dailyLimit: 10 });
  const other = await adult.made("/learning/rules", { activityKey: "read_book", points: 50, dailyLimit: 50 });
  for (const [n, childId] of home.children.entries()) await adult.made("/learning/links", { childId, provider: "minecraft", externalId: `Builder_${n}` });
  const wanted = { kind: "service", name: "Learning app", scopes: ["learning:award"], childIds: [home.children[0]], awardRuleIds: [rule.id] };
  const { credential, secret } = await adult.made("/credentials", wanted);
  assert.deepEqual(credential.awardRuleIds, [rule.id]);
  const app = caller(world, { kind: "service", secret });
  /** The app says that this happened. */
  const did = (event = crypto.randomUUID(), more = {}, key) => app.post("/learning/awards", { sourceEventId: event, externalId: "Builder_0", activityKey: "build_house", ...more }, { key });
  const history = async (n = 0) => (await adult.get(`/children/${home.children[n]}/history`)).body;
  const edit = (more) => adult.send("PUT", `/learning/rules/${rule.id}`, { activityKey: "build_house", points: 5, dailyLimit: 10, archived: false, expectedVersion: 1, ...more });
  return { home, adult, app, rule, other, wanted, did, history, edit };
}

test("an event pays once, however often and with whatever key it is sent, also after a parent took it back", async () => {
  const { adult, did, history, edit } = await family();
  const event = crypto.randomUUID();
  const both = await Promise.all([did(event), did(event)]);
  assert.deepEqual(both.map(({ status }) => status).sort(), [200, 201]);
  assert.equal(both[0].body.id, both[1].body.id);
  assert.deepEqual([(await did(event)).status, (await did(event, {}, "same")).status, (await did(event, {}, "same")).status], [200, 200, 200]);
  assert.deepEqual(said(await did(event, { activityKey: "read_book" })), [409, "event_reused"]);
  const { balance, entries } = await history();
  assert.deepEqual([balance, entries.map(({ kind, title, points }) => [kind, title, points])], [5, [["earned", "build_house", 5]]]);

  // A changed rule changes nothing that was paid.
  assert.equal((await edit({ points: 7, dailyLimit: 1000 })).status, 200);
  const again = (await did(event)).body;
  assert.deepEqual([again.points, again.ruleVersion, again.balance], [5, 1, 5]);

  assert.equal((await adult.post(`/points/${entries[0].id}/reverse`)).status, 200);
  assert.deepEqual([(await did(event)).status, (await history()).balance], [200, 0]);
  assert.equal((await did()).body.points, 7);
});

test("a rule gives its points up to its limit on the family's day, what was taken back included", async () => {
  const { home, adult, did, history, edit } = await family();
  // To the last minute before the family's midnight, which is another time than the server's.
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: "Pacific/Auckland", hour: "numeric", minute: "numeric", hourCycle: "h23" });
  const [hours, minutes] = clock.format(new Date()).split(":").map(Number);
  await home.pass((24 * 60 - 2 - hours * 60 - minutes) * 60);
  await did();
  assert.equal((await did()).status, 201);
  assert.deepEqual(said(await did()), [409, "daily_limit_reached"]);
  await adult.post(`/points/${(await history()).entries[0].id}/reverse`);
  assert.deepEqual(said(await did()), [409, "daily_limit_reached"]);
  await home.pass(3 * 60);
  assert.equal((await did()).status, 201);

  assert.equal((await edit({ archived: true })).status, 200);
  assert.deepEqual(said(await did()), [404, "unknown_activity"]);
  assert.deepEqual(said(await edit({ expectedVersion: 2 })), [409, "rule_archived"]);
  assert.equal((await history()).balance, 10);
});

test("a rule that could never pay is refused, and one that the import brought can still be archived", async () => {
  const { home, adult, rule, did, edit } = await family();
  assert.deepEqual(said(await adult.post("/learning/rules", { activityKey: "plant_tree", points: 20, dailyLimit: 5 })), [422, "limit_too_low"]);
  assert.deepEqual(said(await edit({ points: 11 })), [422, "limit_too_low"]);
  assert.equal((await did()).body.points, 5);
  // As the import brings it along.
  await home.rows(`UPDATE award_rule SET points = 20 WHERE id = '${rule.id}'`);
  assert.equal((await edit({ points: 20, archived: true })).status, 200);
});

test("a learning app's key awards what it was given, to whom it was given, and does nothing else", async () => {
  const { home, adult, app, rule, other, wanted, did, history } = await family();
  const elsewhere = await family();
  for (const wrong of [{ awardRuleIds: [] }, { childIds: [] }, { awardRuleIds: [elsewhere.rule.id] }, { scopes: ["tv:gate"] }]) {
    assert.deepEqual(said(await adult.post("/credentials", { ...wanted, ...wrong })), [400, "invalid_rules"]);
  }
  assert.deepEqual(said(await did(undefined, { externalId: "Builder_1" })), [403, "child_not_permitted"]);
  assert.deepEqual(said(await did(undefined, { activityKey: "read_book" })), [403, "rule_not_permitted"]);
  assert.deepEqual(said(await did(undefined, { externalId: "Nobody" })), [404, "unknown_learner"]);
  assert.deepEqual(said(await did(undefined, { points: 1000 })), [400, "invalid_request"]);
  // An event that another key reported says nothing about its child or rule.
  const event = crypto.randomUUID();
  const wide = await adult.made("/credentials", { ...wanted, childIds: undefined, allChildren: true, awardRuleIds: [rule.id, other.id] });
  const all = caller(world, { kind: "service", secret: wide.secret });
  assert.equal((await all.post("/learning/awards", { sourceEventId: event, externalId: "Builder_1", activityKey: "build_house" })).status, 201);
  assert.deepEqual(said(await did(event, { externalId: "Builder_1" })), [403, "child_not_permitted"]);
  for (const path of ["/children", "/today", "/learning/rules", "/learning/links", `/children/${home.children[0]}/history`]) assert.equal((await app.get(path)).status, 403, path);

  const archived = await adult.send("PATCH", `/children/${home.children[0]}`, { name: "Robin", archived: true, expectedVersion: 1 });
  assert.equal(archived.status, 200, archived.text);
  assert.deepEqual(said(await did()), [409, "child_archived"]);
  assert.deepEqual([(await history()).balance, (await history(1)).balance], [0, 5]);
});
