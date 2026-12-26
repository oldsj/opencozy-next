// Old history gets thinner by itself: what goes, what must never go with it, and that nothing counts twice.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { caller, start } from "../local/world.mjs";

const world = await start();
after(() => world.close());

const [HOUR, DAY] = [3600, 86_400];
const refused = (answer, status, code) => assert.deepEqual([answer.status, answer.body.error?.code], [status, code], answer.text);

/** So many days go by at once, and then what the household does by itself in a night. */
async function sleep(home, days) {
  await home.pass(days * DAY + 60);
  for (const end = Date.now() + 15_000; ; await wait(20)) {
    const [[due, more]] = await home.rows("SELECT json_array(sum(due <= unixepoch() + seconds), sum(kind = 'thin')) AS json FROM job, clock WHERE kind IN ('clean_up', 'thin')");
    if (due + more === 0) return;
    assert.ok(Date.now() < end, "the household's alarm didn't come");
    if (due === 0) await home.pass(5); // the next portion
  }
}

test("old times become days and old words go, but nothing that is open, and nothing is paid or undone twice", async () => {
  const home = await world.family({ name: "Maple House", adults: [["Olive", "thin@example.test"]], children: ["Robin"] });
  const wall = await home.as("display", { scopes: ["today"] });
  const [robin] = home.children;
  let parent = await home.as("adult");
  const history = async () => (await parent.get(`/children/${robin}/history`)).body;
  const redemptions = async () => Object.fromEntries((await parent.get("/redemptions")).body.redemptions.map((one) => [one.id, one]));
  const banked = async () => (await parent.get(`/children/${robin}/screen-time`)).body.bankedSeconds;
  const reverse = ({ id }) => parent.post(`/points/${id}/reverse`);
  const cancel = async (id) => parent.post(`/redemptions/${id}/cancel`, { expectedVersion: (await redemptions())[id].version });

  await parent.post(`/children/${robin}/points`, { points: 100, reason: "A secret reason" });
  const [cat, plants] = [await parent.made("/chores", { childId: robin, title: "Feed the cat", points: 5 }), await parent.made("/chores", { childId: robin, title: "Water the plants", points: 7 })];
  // Paid, taken back, and paid again.
  await parent.post(`/today/chores/${cat.id}/complete`);
  const [first] = (await history()).entries;
  await reverse(first);
  await parent.post(`/today/chores/${cat.id}/complete`);
  const [second] = (await history()).entries;
  await wall.post(`/today/chores/${plants.id}/complete`); // nobody answers
  const { id: gameId } = await parent.made("/rewards", { title: "A game", cost: 10, kind: "item" });
  const { id: timeId } = await parent.made("/rewards", { title: "Some iPad", cost: 10, kind: "screen_time", minutes: 30 });
  const ask = async (rewardId) => (await wall.made(`/children/${robin}/redemptions`, { rewardId })).id;
  const [given, toGive, asked, unused] = [await ask(gameId), await ask(gameId), await ask(gameId), await ask(timeId)];
  for (const id of [given, toGive]) await parent.post(`/inbox/${id}/approve`);
  await parent.post(`/redemptions/${given}/fulfil`, { expectedVersion: 2 });
  const rule = await parent.made("/learning/rules", { activityKey: "read_book", points: 3, dailyLimit: 3 });
  await parent.made("/learning/links", { childId: robin, provider: "minecraft", externalId: "Builder_7" });
  const { secret } = await parent.made("/credentials", { kind: "service", name: "Learning app", scopes: ["learning:award"], childIds: [robin], awardRuleIds: [rule.id] });
  const event = { sourceEventId: crypto.randomUUID(), externalId: "Builder_7", activityKey: "read_book" };
  const learned = () => caller(world, { kind: "service", secret }).post("/learning/awards", event);
  assert.equal((await learned()).status, 201);
  const [before, open, seconds] = [await history(), await redemptions(), await banked()];
  assert.equal(seconds, 1800);

  await sleep(home, 31);
  parent = await home.as("adult");
  const day = home.today();
  const only = ({ at: _, ...entry }) => ({ ...entry, day });
  assert.deepEqual(await history(), { ...before, entries: before.entries.map(only) });
  const { requestedAt: _, fulfilledAt: __, ...rest } = open[given];
  assert.deepEqual(await redemptions(), { ...open, [given]: { ...rest, day } });

  await sleep(home, 366);
  parent = await home.as("adult");
  const { balance, entries } = await history();
  assert.deepEqual([balance, await banked()], [before.balance, seconds]);
  for (const { title, reason } of entries) assert.deepEqual([title, reason], ["Something from over a year ago", undefined]);
  assert.deepEqual(await redemptions(), { ...open, [given]: { ...rest, day, title: "Something from over a year ago" } });
  const { status, body, text } = await parent.get("/household/export");
  assert.equal(status, 200);
  assert.ok(!text.includes("secret reason"));
  const [{ pointsHistory, whatWasDone, learningAwards }] = body.children;
  assert.deepEqual(pointsHistory.map(({ at }) => at), entries.map(() => day));
  assert.deepEqual([whatWasDone.map(({ state }) => state), learningAwards], [["waiting"], [{ day, points: 3, provider: "minecraft" }]]);

  // What was open works as it always did, and what is over stays over.
  refused(await reverse(first), 409, "already_reversed");
  assert.equal((await reverse(second)).status, 200);
  refused(await reverse(second), 409, "already_reversed");
  assert.equal((await learned()).status, 200);
  refused(await cancel(given), 409, "not_cancellable");
  const items = (await parent.get("/inbox")).body.items.map(({ title }) => title);
  assert.deepEqual(items.sort(), ["A game", "Water the plants"]);
  for (const { id } of (await parent.get("/inbox")).body.items) assert.equal((await parent.post(`/inbox/${id}/approve`)).status, 200);
  for (const id of [toGive, asked, unused]) {
    assert.equal((await cancel(id)).status, 200);
    refused(await cancel(id), 409, "not_cancellable");
  }
  assert.deepEqual([(await history()).balance, await banked()], [before.balance - 5 + 7 + 30, 0]);
});

/** When New York's clocks last changed, at least five weeks ago, and how many hours that day had. */
function clockChange() {
  const local = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", hourCycle: "h23" });
  const offset = (at) => (Number(local.format(at * 1000)) - new Date(at * 1000).getUTCHours() + 24) % 24;
  let at = Math.floor(Date.now() / 1000 / HOUR) * HOUR - 35 * DAY;
  while (offset(at) === offset(at - HOUR)) at -= HOUR;
  return { midnight: at - 2 * HOUR, length: (24 + offset(at - HOUR) - offset(at)) * HOUR };
}

test("time goes to the family's own days, once, whether the household thins every night or after a long sleep", async () => {
  const { midnight, length } = clockChange();
  // Each night takes the one home a minute or more further than the other. From noon, no midnight comes between them.
  const [hour, minute] = new Date().toLocaleTimeString("en-GB", { timeZone: "America/New_York" }).split(":").map(Number);
  const untilNoon = ((36 - hour) * HOUR - minute * 60) % DAY;
  const now = Math.floor(Date.now() / 1000) + untilNoon;
  const [nightly, once] = await Promise.all([0, 1].map((n) => world.family({ name: "Maple House", adults: [["Olive", `night${n}@example.test`]], children: ["Robin"] })));
  const kept = {};
  for (const home of [nightly, once]) {
    await home.pass(untilNoon);
    const [robin] = home.children;
    const parent = await home.as("adult");
    const { id: tv } = await parent.made("/tvs", { name: "Den TV" });
    await home.rows(`INSERT INTO credit (id, child, screen, seconds, used, closed, created) VALUES ('used', '${robin}', 'ipad', 60, 60, 0, ${midnight - 1}), ('left', '${robin}', 'ipad', 60, 59, 0, ${midnight - 1})`);
    // From an hour before the day with the clock change to half an hour after it.
    await home.rows(`INSERT INTO unlock (id, child, credit, starts, ends) VALUES ('long', '${robin}', 'used', ${midnight - HOUR}, ${midnight + length + HOUR / 2})`);
    // Then every five hours one hour of iPad, for ten days, and two of TV. In the week to come about half of it gets old.
    await home.rows(`WITH RECURSIVE n (n, at) AS (SELECT 0, ${now - 30 * DAY} UNION ALL SELECT n + 1, at + ${5 * HOUR} FROM n WHERE n < 47)
      INSERT INTO unlock (id, child, credit, starts, ends) SELECT n, '${robin}', 'used', at, at + ${HOUR} FROM n`);
    await home.rows(`INSERT INTO tv_session (id, tv, child, started, charged, ended, why)
      SELECT id, '${tv}', iif(rowid % 2, child, NULL), starts, 0, ends + ${HOUR}, 'done' FROM unlock WHERE id <> 'long'`);
    await home.rows(`INSERT INTO tv_opening (id, tv, action, at, assistant, session) SELECT id, tv, 'close', ended, 0, id FROM tv_session`);
    // More than two portions, and the seconds around both midnights.
    await home.rows(`WITH RECURSIVE n (n) AS (SELECT 0 UNION ALL SELECT n + 1 FROM n WHERE n < 1199)
      INSERT INTO entry (id, child, kind, points, source, title, at) SELECT n, '${robin}', 'correction', 1, n, 'Correction',
        ${midnight} + CASE n % 4 WHEN 0 THEN -1 WHEN 1 THEN 0 WHEN 2 THEN ${length - 1} ELSE ${length} END FROM n`);
  }
  for (let night = 0; night < 7; night++) await sleep(nightly, 1);
  await sleep(once, 7);

  for (const home of [nightly, once]) {
    const rows = (sql) => home.rows(sql);
    const days = await rows("SELECT json_array(screen, day, seconds) AS json FROM screen_day ORDER BY screen, day");
    const left = "ends - starts AS seconds FROM unlock UNION ALL SELECT ended - started FROM tv_session WHERE child IS NOT NULL";
    const [sum] = await rows(`SELECT CAST((SELECT sum(seconds) FROM screen_day) + (SELECT sum(seconds) FROM (SELECT ${left})) AS TEXT) AS json`);
    assert.equal(sum, 48 * HOUR + 24 * 2 * HOUR + HOUR + length + HOUR / 2, "no second is lost or counted twice");
    const date = (at) => new Date(at * 1000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });
    const change = [date(midnight - 1), date(midnight), date(midnight + length)];
    assert.deepEqual(days.filter(([, day]) => change.includes(day)), change.map((day, n) => ["ipad", day, [HOUR, length, HOUR / 2][n]]));
    const entries = await rows("SELECT json_array(day_only, strftime('%F', at, 'unixepoch'), count(*)) AS json FROM entry GROUP BY day_only, at ORDER BY at");
    assert.deepEqual(entries, change.map((day, n) => [1, day, [300, 600, 300][n]]));
    assert.deepEqual(await rows("SELECT json_array(id, day_only) AS json FROM credit ORDER BY id"), [["left", 0], ["used", 0]], "a window of its last month is still there");
    kept[home.store] = [days, await rows("SELECT json_quote(id) AS json FROM unlock UNION ALL SELECT json_quote(id) FROM tv_session UNION ALL SELECT json_quote(id) FROM tv_opening")];

    const everything = async () => ({ ...(await home.everything()), clock: undefined, backup: undefined });
    const all = await everything();
    await rows("INSERT INTO job (kind, key, due) VALUES ('thin', '', unixepoch())");
    await sleep(home, 0);
    assert.deepEqual(await everything(), all, "once more changes nothing");
  }
  assert.deepEqual(kept[nightly.store], kept[once.store]);
  assert.ok(kept[once.store][1].length > 0, "the newest are still whole");
});

test("a chore with a date that was paid stays done, however long ago", async () => {
  const home = await world.family({ name: "Maple House", adults: [["Olive", "dated@example.test"]], children: ["Robin"] });
  let parent = await home.as("adult");
  const { id } = await parent.made("/chores", { childId: home.children[0], title: "Rake the leaves", points: 8, date: home.today() });
  assert.equal((await parent.post(`/today/chores/${id}/complete`)).body.state, "complete");
  for (const days of [31, 366]) {
    await sleep(home, days);
    parent = await home.as("adult");
    assert.deepEqual((await parent.get("/today")).body.children[0].groups, []);
    refused(await parent.post(`/today/chores/${id}/complete`), 404, "not_found");
  }
  assert.equal((await parent.get(`/children/${home.children[0]}/history`)).body.balance, 8);
});
