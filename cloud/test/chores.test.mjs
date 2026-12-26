// From a chore to its points: what must hold whoever taps what, and how often.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { start } from "../local/world.mjs";

const world = await start();
after(() => world.close());

let families = 0;
/** A family, a parent, a wall screen, and a chore for the first child. */
async function family(points = 5) {
  const home = await world.family({ name: "Maple House", adults: [["Olive", `olive${families++}@example.test`]], children: ["Robin", "Wren"] });
  const [parent, wall] = [await home.as("adult"), await home.as("display", { scopes: ["today"] })];
  const [robin, wren] = home.children;
  const chore = (await parent.post("/chores", { childId: robin, title: "Feed the cat", points })).body;
  const item = async () => (await parent.get("/inbox")).body.items[0];
  const history = async (child = robin) => (await parent.get(`/children/${child}/history`)).body;
  const today = async (child = robin) => (await wall.get("/today")).body.children.find((one) => one.child.id === child);
  return { home, parent, wall, robin, wren, chore, item, history, today };
}
const refused = (answer, status, code) => assert.deepEqual([answer.status, answer.body.error?.code], [status, code], answer.text);

test("a child ticks, a parent approves, and the points land once", async () => {
  const { parent, wall, chore, item, history, today } = await family();
  assert.equal((await wall.post(`/today/chores/${chore.id}/complete`)).body.state, "pending");
  refused(await wall.post(`/today/chores/${chore.id}/complete`), 409, "already_done");
  assert.equal((await history()).balance, 0);
  const waiting = await item();
  assert.deepEqual([waiting.title, waiting.points, waiting.child.name], ["Feed the cat", 5, "Robin"]);
  // Two parents at the same moment, and one of them again later.
  const answers = await Promise.all([1, 2, 3].map(() => parent.post(`/inbox/${waiting.id}/approve`)));
  assert.deepEqual(answers.map((answer) => answer.status).sort(), [200, 409, 409]);
  refused(await parent.post(`/inbox/${waiting.id}/approve`), 409, "already_decided");
  refused(await parent.post(`/inbox/${waiting.id}/reject`), 409, "already_decided");
  const { balance, entries } = await history();
  assert.equal(balance, 5);
  assert.deepEqual(entries.map(({ kind, points, title, by }) => ({ kind, points, title, by })), [{ kind: "earned", points: 5, title: "Feed the cat", by: "Olive" }]);
  const { child, groups } = await today();
  assert.deepEqual([child.points, child.earnedToday, child.completed, child.total, groups[0].done], [5, 5, 1, 1, true]);
  assert.equal(await item(), undefined);
});

test("what a parent sends back can be done again, and pays once", async () => {
  const { parent, wall, chore, item, history, today } = await family();
  await wall.post(`/today/chores/${chore.id}/complete`);
  const first = await item();
  await parent.post(`/inbox/${first.id}/reject`, { reason: "The bowl is empty." });
  assert.deepEqual((await today()).groups[0].items[0], { id: chore.id, title: "Feed the cat", points: 5, state: "open", rejectedReason: "The bowl is empty." });
  await wall.post(`/today/chores/${chore.id}/complete`);
  // A late answer to the first one decides nothing about the second.
  refused(await parent.post(`/inbox/${first.id}/approve`), 409, "already_decided");
  assert.equal((await parent.post(`/inbox/${(await item()).id}/approve`)).status, 200);
  assert.equal((await history()).balance, 5);
});

test("points are taken back once, never below zero, and the chore is open again", async () => {
  const { parent, robin, chore, history, today } = await family();
  await parent.post(`/today/chores/${chore.id}/complete`); // a parent's own tick counts at once
  const award = (await history()).entries[0];
  // While the points are gone they can't be taken back.
  assert.equal((await parent.post(`/children/${robin}/points`, { points: -3, reason: "A sticker" })).status, 201);
  refused(await parent.post(`/points/${award.id}/reverse`), 409, "points_spent");
  refused(await parent.post(`/children/${robin}/points`, { points: -3, reason: "Another" }), 409, "not_enough_points");
  refused(await parent.post(`/children/${robin}/points`, { points: 0, reason: "Nothing" }), 422, "invalid_amount");
  assert.equal((await parent.post(`/children/${robin}/points`, { points: 3, reason: "The sticker fell off" })).status, 201);
  const both = await Promise.all([1, 2].map(() => parent.post(`/points/${award.id}/reverse`, { reason: "A mistake" })));
  assert.deepEqual(both.map((answer) => answer.status).sort(), [200, 409]);
  const { balance, entries } = await history();
  assert.deepEqual([balance, entries.map((entry) => entry.kind)], [0, ["reversed", "corrected", "corrected", "earned"]]);
  assert.equal(entries[3].reversedBy, entries[0].id);
  refused(await parent.post(`/points/${entries[0].id}/reverse`), 409, "not_an_award");
  assert.equal((await today()).groups[0].items[0].state, "open");
  await parent.post(`/today/chores/${chore.id}/complete`);
  assert.equal((await history()).balance, 5);
});

test("a routine waits for its last step, and an edit keeps the ticks of the steps that stay", async () => {
  const { parent, wall, robin, wren, today } = await family();
  const made = (await parent.post("/routines", { childId: robin, title: "Bedtime", points: 2, steps: ["Teeth", "Book"] })).body;
  const [teeth, book] = made.steps;
  const check = (step) => wall.post(`/today/routines/${made.id}/steps/${step.id}/check`);
  assert.deepEqual((await check(teeth)).body.items.map((item) => item.state), ["complete", "open"]);
  const edit = { childId: robin, title: "Bedtime", points: 2, days: [], expectedVersion: 1 };
  const steps = [{ title: "Bath" }, { id: teeth.id, title: "Brush teeth" }, { id: book.id, title: "Book" }];
  const edited = (await parent.send("PUT", `/routines/${made.id}`, { ...edit, steps })).body;
  assert.equal(edited.version, 2);
  refused(await parent.send("PUT", `/routines/${made.id}`, { ...edit, steps }), 409, "version_conflict");
  refused(await parent.send("PUT", `/routines/${made.id}`, { ...edit, expectedVersion: 2, steps: [{ id: robin, title: "?" }] }), 422, "no_such_step");
  const routine = async (child) => (await today(child)).groups.find((group) => group.kind === "routine");
  assert.deepEqual((await routine(robin)).items.map((item) => item.state), ["open", "complete", "open"]);
  await check(book);
  assert.equal((await check(edited.steps[0])).body.pending, true);
  // Done is done: another child gets it from tomorrow on.
  assert.equal((await parent.send("PUT", `/routines/${made.id}`, { ...edit, childId: wren, expectedVersion: 2, steps: [{ id: teeth.id, title: "Teeth" }] })).status, 200);
  assert.equal((await routine(robin)).pending, true);
  assert.equal(await routine(wren), undefined);
});

test("a routine whose last open step is removed still takes a tap to finish", async () => {
  const { parent, wall, robin, item, history, today } = await family();
  const made = (await parent.post("/routines", { childId: robin, title: "Bedtime", points: 2, steps: ["Teeth", "Book", "Bath"] })).body;
  const [teeth, book] = made.steps;
  const check = (step) => wall.post(`/today/routines/${made.id}/steps/${step.id}/check`);
  await check(teeth);
  await check(book);
  await parent.send("PUT", `/routines/${made.id}`, { childId: robin, title: "Bedtime", points: 2, days: [], steps: [teeth, book], expectedVersion: 1 });
  const states = (await today()).groups.find((group) => group.kind === "routine").items.map((step) => step.state);
  assert.deepEqual([states, await item()], [["complete", "open"], undefined]);
  assert.equal((await check(book)).body.pending, true);
  await parent.post(`/inbox/${(await item()).id}/approve`);
  assert.equal((await history()).balance, 2);
});

test("a tick held for one child never counts for another who has the chore by now", async () => {
  const { home, parent, wall, robin, wren, chore, item, history } = await family();
  const tick = (more) => wall.post(`/today/chores/${chore.id}/complete`, { day: home.today(), ...more });
  await parent.send("PUT", `/chores/${chore.id}`, { childId: wren, title: "Feed the cat", points: 5, days: [], expectedVersion: 1 });
  refused(await tick({ childId: robin }), 409, "not_on_list");
  assert.equal(await item(), undefined);
  assert.equal((await tick()).status, 200); // one saved before it carried the child
  assert.equal((await item()).child.name, "Wren");
  // Wren did it, so a move back changes nothing about today.
  await parent.send("PUT", `/chores/${chore.id}`, { childId: robin, title: "Feed the cat", points: 5, days: [], expectedVersion: 2 });
  refused(await tick({ childId: robin }), 409, "not_on_list");
  refused(await tick({ childId: wren }), 409, "already_done");
  await parent.post(`/inbox/${(await item()).id}/approve`);
  assert.deepEqual([(await history(robin)).balance, (await history(wren)).balance], [0, 5]);
});

test("a tick counts for its day: today and the two before", async () => {
  const { home, wall, chore, history, parent, item } = await family();
  const tick = (offset) => wall.post(`/today/chores/${chore.id}/complete`, { day: home.today(offset) });
  refused(await tick(-1), 409, "not_on_list"); // it is from today
  refused(await tick(1), 409, "not_yet");
  await home.pass(2 * 86_400);
  assert.equal((await tick(0)).status, 200);
  refused(await tick(0), 409, "already_done");
  await parent.post(`/inbox/${(await item()).id}/approve`);
  assert.equal((await history()).balance, 5);
  await home.pass(3 * 86_400);
  refused(await tick(1), 409, "too_late");
});

test("a chore for one date pays once for it, and again only for another date", async () => {
  const { home, parent, robin, chore, history, today } = await family();
  const date = home.today(1);
  const asked = { childId: robin, title: "Rake the leaves", points: 8, date };
  const made = (await parent.post("/chores", asked)).body;
  assert.deepEqual([made.days, made.date, made.dateState], [[], date, "open"]);
  for (const [wrong, code] of [[{ days: [1] }, "days_and_date"], [{ date: home.today(-1) }, "invalid_date"], [{ date: home.today(400) }, "invalid_date"]]) {
    refused(await parent.post("/chores", { ...asked, ...wrong }), 422, code);
  }
  const titles = async () => (await today()).groups.flatMap((group) => group.items.map((item) => item.title));
  const one = async () => (await parent.get("/chores")).body.find((one) => one.id === made.id);
  assert.deepEqual(await titles(), ["Feed the cat"]);
  refused(await parent.post(`/today/chores/${made.id}/complete`), 409, "not_on_list");
  await home.pass(86_400);
  assert.deepEqual(await titles(), ["Feed the cat", "Rake the leaves"]);
  await parent.post(`/today/chores/${made.id}/complete`);
  assert.equal((await one()).dateState, "complete");
  // Asked for again, for the day after. The date that is over may stay when something else changes.
  const edit = { childId: robin, title: "Rake", points: 8, days: [], date: home.today(2), expectedVersion: 1 };
  assert.equal((await parent.send("PUT", `/chores/${made.id}`, edit)).body.dateState, "open");
  await home.pass(2 * 86_400);
  assert.equal((await one()).dateState, "missed");
  assert.equal((await parent.send("PUT", `/chores/${made.id}`, { ...edit, title: "Rake them", expectedVersion: 2 })).status, 200);
  assert.equal((await history()).balance, 8);
  // Nobody did it for the new date, so it stays.
  await home.pass(14 * 86_400);
  assert.equal((await one()).dateState, "missed");
  assert.equal((await parent.get("/chores")).body[0].id, chore.id);
});

test("a missed chore stays until it is done, pays once for its own date, and goes 14 days after that", async () => {
  const { home, wall, robin, wren, today, ...first } = await family();
  let { parent } = first; // a parent signs in again after some weeks
  const item = async () => (await parent.get("/inbox")).body.items[0];
  const history = async (child) => (await parent.get(`/children/${child}/history`)).body;
  const date = home.today();
  const asked = { childId: robin, title: "Rake the leaves", points: 8, date };
  const { id } = (await parent.post("/chores", asked)).body;
  const tick = (body) => wall.post(`/today/chores/${id}/complete`, body);
  const shown = async (child) => (await today(child)).groups.flatMap((group) => group.items).find((one) => one.id === id);
  const listed = async () => (await parent.get("/chores")).body.find((one) => one.id === id)?.dateState;
  const paid = async () => [(await history(robin)).balance, (await history(wren)).balance];
  assert.equal((await shown(robin)).date, undefined);
  await home.pass(20 * 86_400);
  const open = { id, title: "Rake the leaves", date, points: 8, state: "open" };
  assert.deepEqual([(await today()).groups[0].items[0], await listed()], [open, "missed"]);

  // It goes to the other child, who gets it. What the first one ticked before that never pays the other.
  assert.equal((await parent.send("PUT", `/chores/${id}`, { ...asked, childId: wren, days: [], expectedVersion: 1 })).status, 200);
  assert.deepEqual([await shown(robin), await shown(wren)], [undefined, open]);
  refused(await tick({ day: home.today(20), childId: robin }), 409, "not_on_list");
  refused(await tick({ day: home.today(-1), childId: wren }), 409, "too_late");
  refused(await tick({ day: home.today(21), childId: wren }), 409, "not_yet");
  assert.equal(await item(), undefined);

  // Ticked days ago on a wall that was offline, for a day after its date, and sent back.
  assert.equal((await tick({ day: home.today(15), childId: wren })).body.date, date);
  await parent.post(`/inbox/${(await item()).id}/reject`, { reason: "The back too." });
  assert.deepEqual(await shown(wren), { ...open, rejectedReason: "The back too." });
  assert.equal((await tick()).body.state, "pending");
  refused(await tick({ day: date, childId: wren }), 409, "already_done");

  // However long it waits for a parent, it stays. Approved, it stays for that day.
  await home.pass(40 * 86_400);
  parent = await home.as("adult");
  assert.deepEqual([(await shown(wren)).state, await listed()], ["pending", "pending"]);
  assert.equal((await parent.post(`/inbox/${(await item()).id}/approve`)).status, 200);
  assert.deepEqual([(await shown(wren)).state, await paid()], ["complete", [0, 8]]);
  for (const day of [date, home.today(59), home.today(60)]) refused(await tick({ day }), 409, "already_done");
  await home.pass(86_400);
  assert.deepEqual([await shown(wren), await listed()], [undefined, "complete"]);
  refused(await tick(), 409, "already_done");

  // Taken back, it is open again, and pays once more in place of that.
  const undo = async () => parent.post(`/points/${(await history(wren)).entries[0].id}/reverse`);
  assert.equal((await undo()).status, 200);
  assert.deepEqual([await shown(wren), await paid()], [open, [0, 0]]);
  assert.equal((await parent.post(`/today/chores/${id}/complete`)).body.state, "complete");
  await home.pass(14 * 86_400);
  assert.equal(await listed(), "complete");
  await home.pass(86_400);
  assert.equal(await listed(), undefined);
  refused(await tick(), 404, "not_found");
  assert.deepEqual(await paid(), [0, 8]);
});

test("a command counts once, whatever happens in between", async () => {
  const { home, parent, robin, chore, history } = await family();
  const key = "the-same-key";
  const child = { name: "Finch" };
  // Many at the same moment, as when the connection is slow and somebody taps again.
  const all = await Promise.all(Array.from({ length: 5 }, () => parent.post("/children", child, { key })));
  assert.equal(new Set(all.map((answer) => answer.text)).size, 1);
  assert.equal(all.filter((answer) => answer.headers.get("Idempotent-Replayed") === "true").length, 4);
  refused(await parent.post("/children", { name: "Lark" }, { key }), 422, "idempotency_key_reused");
  refused(await (await home.as("adult")).post("/children", child, { key }), 422, "idempotency_key_reused");
  assert.equal((await parent.get("/children")).body.items.length, 3);
  // A no stays a no, also when it would work by now.
  const take = () => parent.post(`/children/${robin}/points`, { points: -5, reason: "A treat" }, { key: "take" });
  refused(await take(), 409, "not_enough_points");
  await parent.post(`/today/chores/${chore.id}/complete`, {}, { key: "tick" });
  refused(await take(), 409, "not_enough_points");

  await home.crash();
  const again = await parent.post("/children", child, { key });
  assert.deepEqual([again.text, again.headers.get("Idempotent-Replayed")], [all[0].text, "true"]);
  await parent.post(`/today/chores/${chore.id}/complete`, {}, { key: "tick" });
  assert.equal((await history()).balance, 5);

  // A child's page has a new session every day. A tick whose answer got lost still counts as sent.
  const device = (await home.as("device")).id;
  const tick = async (page) => page.post(`/today/chores/${chore.id}/complete`, { day: home.today() }, { key: "held" });
  const [first, second] = [await tick(await home.as("device-web", { device })), await tick(await home.as("device-web", { device }))];
  assert.deepEqual([second.status, second.text, second.headers.get("Idempotent-Replayed")], [first.status, first.text, "true"]);
  refused(await tick(await home.as("device-web")), 422, "idempotency_key_reused");

  // A week later the household forgets the answers by itself.
  const kept = () => home.rows("SELECT json_quote(key) AS json FROM command");
  assert.ok((await kept()).includes(key));
  await home.pass(8 * 86_400);
  for (const end = Date.now() + 10_000; (await kept()).length > 0; ) {
    assert.ok(Date.now() < end, "the household's alarm didn't come");
    await new Promise((done) => setTimeout(done, 20));
  }
});
