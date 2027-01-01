// AI help: nothing leaves this server before every parent has said yes, then only what a question needs, to the
// service they said yes to. The key is never seen again, what was asked is gone after a day, and nothing that an
// answer says changes anything by itself.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, afterEach, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import * as ai from "../local/outside/ai.mjs";
import { at, calendar, day, files, whole } from "../local/outside/calendar.mjs";
import { agree, setUp, setup } from "../local/things/help.mjs";
import { here, start } from "../local/world.mjs";

const world = await start();
after(() => world.close());
afterEach(() => Object.assign(ai.now, { answer: undefined, slow: 0 }));
const code = (answer) => answer.body?.error?.code;
const until = async (done) => {
  for (const end = Date.now() + 10_000; ; await wait(20)) {
    const found = await done();
    if (found) return found;
    assert.ok(Date.now() < end, "it never happened");
  }
};
/** Answers our message with these, one after the other. */
const says = (...all) => {
  ai.now.answer = ({ body }) => body && Response.json(ai.said(body.model, [{ type: "text", text: JSON.stringify(all.length > 1 ? all.shift() : all[0]) }]));
};
const wants = (...parts) => ({ answer: null, parts, day: null, from: null, to: null, weeks: [] });
const compatible = { service: "compatible", model: "made-up/small", address: `${ai.COMPATIBLE}/v1` };

let families = 0;
/** A family with two parents, and AI help with a key of its own if it is `on`. */
async function family({ on = true, at = world, ...more } = {}) {
  const n = families++;
  const home = await at.family({ name: "Maple House", adults: [["Olive Maple", `olive${n}@example.test`], ["Ash Maple", `ash${n}@example.test`]], children: ["Robin Maple", "Wren"] });
  const [adult, ash] = await Promise.all(home.adults.map((adult) => home.as("adult", { adult })));
  const key = `made-up-${randomBytes(16).toString("hex")}`;
  const ask = (who = adult, text = "What’s on tomorrow?", more) => who.post("/help/questions", { text }, more);
  const help = async (who = adult) => (await who.get("/help")).body;
  /** A yes to what the page shows now, or to something else. */
  const say = async (who, more) => {
    const { terms, setup } = await help(who);
    return who.send("PUT", "/help/answer", { yes: true, terms, service: setup?.service ?? "anthropic", version: setup?.version ?? 1, ...more });
  };
  const change = async (more) => adult.send("PUT", "/help/setup", { ...setup, expectedVersion: (await help()).setup?.version ?? 0, ...more });
  const asked = async (who = adult) => (await who.get("/help/questions")).body.questions;
  /** What the services have heard with this family's key: all, or only what says something about the family. */
  const heard = () => ai.asked.filter((one) => one.key === key);
  const sent = () => heard().filter(({ body }) => body);
  if (on) {
    await setUp(adult, { key, ...more });
    await agree(home);
  }
  return Object.assign(home, { adult, ash, key, ask, help, say, change, asked, heard, sent });
}
/** The family's data in a request. */
const message = ({ body }) => JSON.parse(body.messages.at(-1).content);

test("nothing is sent before everybody's yes, nor after one no, a new parent or another service", async () => {
  const home = await family({ on: false });
  const { adult, ash, key, ask, help, say, change, sent } = home;
  const no = async (why, who) => assert.deepEqual([code(await ask(who)), sent().length], [why, 0]);
  await no("not_set_up");
  const words = readFileSync(new URL("../../web/src/routes/help/terms.ts", import.meta.url), "utf8");
  assert.equal(Number(/^export const TERMS = (\d+);$/m.exec(words)?.[1]), (await help()).terms, "raise both when the words change");
  assert.equal(code(await say(adult)), "not_set_up");
  assert.equal((await change({ key })).status, 200);
  await no("not_on");
  await say(adult);
  await no("not_on");
  assert.deepEqual([(await help()).on, (await help()).waitsFor, (await help()).yours], [false, ["Ash Maple"], "yes"]);
  for (const other of [{ terms: 2 }, { service: "openai" }, { version: 2 }]) assert.equal(code(await say(ash, other)), "other_terms");
  await no("not_on");
  await say(ash);
  assert.equal((await help()).on, true);
  for (const kind of ["phone", "display", "device", "device-web", "service", "assistant"]) {
    assert.equal((await ask(await home.as(kind, { scopes: ["today"] }))).status, 403, kind);
  }
  assert.equal(sent().length, 0);

  const mine = await ask();
  assert.equal(mine.body.state, "answered", mine.text);
  const count = sent().length;
  const still = async (why, who) => assert.deepEqual([code(await ask(who)), sent().length], [why, count]);
  assert.deepEqual([(await home.asked(ash)).length, (await home.asked()).length], [0, 1], "nobody else sees it");
  assert.equal((await say(ash, { yes: false, terms: 7, service: "openai", version: 99 })).status, 200, "a no always counts");
  await still("not_on");
  await say(ash);
  const { id } = await adult.made("/adults", { name: "Cora", email: `${randomUUID()}@example.test` });
  await still("not_on");
  await home.removeAdult(id);
  assert.equal((await help()).on, true);

  // Another service: every yes from before is over, also after a change back.
  assert.equal((await change({ ...compatible, key })).status, 200);
  await still("not_on");
  assert.deepEqual([(await help()).yours, await home.asked()], ["old", []]);
  await agree(home);
  assert.equal((await ask()).body.state, "answered");
  assert.equal(sent().at(-1).url, `${ai.COMPATIBLE}/v1/chat/completions`);
  await change({ key });
  assert.equal(code(await ask()), "not_on");

  // Another address of the same kind of service, while a parent still has the page with the one before open.
  await change({ ...compatible, key });
  await say(ash);
  const { version } = (await help()).setup;
  const elsewhere = { ...compatible, address: `${ai.COMPATIBLE}/other/v1`, key };
  assert.equal((await change(elsewhere)).status, 200);
  assert.equal(code(await say(adult, { version })), "other_terms");
  assert.equal((await adult.send("DELETE", "/help/setup")).status, 204);
  assert.equal((await change(elsewhere)).status, 200);
  for (let old = 1; old <= version + 1; old++) assert.equal(code(await say(adult, { version: old })), "other_terms", "nor to one that was removed");
  await agree(home);
  await change({ ...elsewhere, key: undefined, questionsAMonth: 7 });
  assert.equal((await help()).on, true, "the limit alone asks nobody again");
});

test("a server without the switch sends nothing, and one that pays does so only for Anthropic", async () => {
  const on = (vars, secrets) => start({ config: { ...here.config, vars: { ...here.config.vars, ...vars } }, secrets: { ...here.secrets, ...secrets } });
  const [off, pays] = await Promise.all([on({ AI_HELP: "" }), on({ AI_SERVICE: "anthropic", AI_MODEL: "claude-haiku-4-5" }, { AI_KEY: "made-up-of-the-server" })]);
  try {
    const closed = await family({ on: false, at: off });
    const { available, on } = await closed.help();
    assert.deepEqual([available, on], [false, false]);
    for (const refused of [closed.change({ key: closed.key }), closed.say(closed.adult), closed.ask(), closed.adult.get("/help/questions")]) assert.equal(code(await refused), "not_available");
    assert.equal(closed.heard().length, 0);

    const home = await family({ on: false, at: pays });
    assert.equal((await home.help()).included, true);
    const included = { pays: "included", key: undefined, questionsAMonth: 200 };
    for (const other of [{ service: "openai", model: "gpt-made-up", zeroRetention: true }, compatible]) assert.equal(code(await home.change({ ...included, ...other })), "not_included");
    assert.deepEqual([code(await home.change({ ...included, questionsAMonth: 201 })), (await home.help()).setup], ["invalid_request", undefined]);
    const { body } = await home.change(included);
    assert.deepEqual([body.setup.model, body.setup.keyEnding, body.on], ["claude-haiku-4-5", undefined, false]);
    await agree(home);
    assert.equal((await home.ask()).body.state, "answered");
    assert.equal(ai.asked.at(-1).key, "made-up-of-the-server");
    assert.equal((await home.help()).centsThisMonth, 1);
    // Somebody else pays: everybody is asked again, both ways.
    for (const pays of [{ key: home.key }, included]) {
      assert.equal((await home.change(pays)).status, 200);
      assert.deepEqual([(await home.help()).yours, await home.asked(), code(await home.ask())], ["old", [], "not_on"]);
      await agree(home);
      assert.equal((await home.ask()).body.state, "answered");
    }
  } finally {
    await Promise.all([off.close(), pays.close()]);
  }
  assert.equal(code(await (await family({ on: false })).change({ pays: "included", key: undefined })), "not_included");
});

test("a no, a removed key or a deleted question also ends the one that is being asked", async () => {
  for (const [end, status] of [
    [(home) => home.say(home.ash, { yes: false }), 200],
    [(home) => home.adult.send("DELETE", "/help/setup"), 404],
    [(home) => home.adult.send("DELETE", "/help/questions"), 404],
    [(home) => home.removeAdult(home.adults[0]), 401],
  ]) {
    const home = await family();
    ai.now.answer = async ({ body }) => {
      ai.now.answer = undefined;
      if (body) await end(home);
    };
    const answer = await home.ask();
    assert.deepEqual([answer.status, answer.body.state, home.sent().length], [status, status === 200 ? "failed" : undefined, 1], answer.text);
    const kept = await home.rows("SELECT json_quote(state) AS json FROM help_question");
    assert.deepEqual(kept, status === 200 ? ["failed"] : []);
  }
});

test("today's list is the one on every screen, without what was done yesterday", async () => {
  const home = await family();
  const { adult } = home;
  const chore = (title) => adult.made("/chores", { childId: home.children[0], title, points: 1, date: day() });
  const { id } = await chore("Done yesterday");
  await chore("Missed yesterday");
  assert.equal((await adult.post(`/today/chores/${id}/complete`)).status, 200);
  await home.pass(24 * 60 * 60);
  says(wants("day"), { answer: "Here you are.", suggestions: [] });
  await home.ask();
  const { list } = message(home.sent().at(-1)).family.day;
  assert.deepEqual(list, [{ child: "c1", kind: "chore", title: "Missed yesterday", state: "missed" }]);
});

test("only the parts that it asked for are sent, and of those only what is on the page", async () => {
  const home = await family();
  const { adult, sent } = home;
  const [robin, wren] = home.children;
  const url = `https://calendar.example.test/${randomUUID()}.ics`;
  const more = ["LOCATION:12 Secret Street", "DESCRIPTION:A secret note", "ORGANIZER:mailto:guest@example.test", "ATTENDEE;CN=Secret Guest:mailto:guest@example.test"];
  files.set(url, calendar(at("one", day(1), "160000", "Swimming", ...more), whole("two", day(2), "Picture day"), at("three", day(3), "100000", "Secret visit", "CLASS:PRIVATE"), at("later", day(40), "100000", "Far away")));
  await adult.made("/calendars", { name: "olive.secret@example.test", url, color: "butter", showOnDisplay: true });
  files.set(`${url}?adults`, calendar(at("four", day(1), "170000", "Secret surprise")));
  await adult.made("/calendars", { name: "Not on the wall", url: `${url}?adults`, color: "sky", showOnDisplay: false });
  const events = async () => (await adult.get(`/calendar?from=${day()}&to=${day(5)}`)).body.events;
  const [swimming] = await until(async () => ((await events()).length === 4 ? events() : undefined));
  await adult.send("PUT", `/calendar/events/${swimming.id}/children`, { children: [robin], scope: "series" });
  await adult.made("/chores", { childId: robin, title: "Feed the cat", points: 5 });
  await adult.made("/routines", { childId: wren, title: "Bedtime", points: 2, steps: ["A secret step"] });
  await adult.send("PUT", `/meals/${day()}/dinner`, { title: "Soup", note: "With bread", expectedVersion: 0 });
  await adult.made("/rewards", { title: "Choose a game", cost: 5, kind: "item" });
  await adult.made("/rewards", { title: "TV time", cost: 6, kind: "screen_time", minutes: 47, target: "tv" });
  await adult.made(`/children/${robin}/points`, { points: 9, reason: "A secret reason" });

  const each = {
    day: ({ day: { list, ...rest } }) => (assert.equal(rest.date, day()), list),
    // It keeps nothing from before yesterday, so nothing may look as if it hadn't been on.
    calendar: ({ calendar }) => (assert.equal(calendar.from, day(-1)), calendar.events),
    meals: ({ meals }) => meals.filter(({ dinner }) => dinner),
    points: ({ points }) => [points.children, points.rewards],
  };
  const expected = {
    day: [{ child: "c1", kind: "chore", title: "Feed the cat", state: "open" }, { child: "c2", kind: "routine", title: "Bedtime", state: "open" }],
    calendar: [
      { title: "Swimming", allDay: false, from: `${day(1)} 16:00`, to: `${day(1)} 17:00`, for: ["c1"] },
      { title: "Picture day", allDay: true, from: day(2), to: day(2), for: [] },
      { title: null, allDay: false, from: `${day(3)} 10:00`, to: `${day(3)} 11:00`, for: [] },
    ],
    meals: [{ date: day(), weekday: new Date(day()).toLocaleDateString("en-US", { weekday: "long", timeZone: "UTC" }), breakfast: null, lunch: null, dinner: { title: "Soup", note: "With bread" } }],
    points: [[{ child: "c1", points: 9 }, { child: "c2", points: 0 }], [{ title: "Choose a game", price: 5 }, { title: "TV time", price: 6 }]],
  };
  for (const [part, read] of Object.entries(each)) {
    says({ ...wants(part), from: day(-9), to: day(365) }, { answer: "Here you are.", suggestions: [] });
    const { body } = await home.ask(adult, `About ${part}`);
    assert.deepEqual([body.state, body.lookedAt], ["answered", [part]]);
    const [first, second] = sent().slice(-2).map(message);
    assert.deepEqual(Object.keys(first).sort(), ["before", "question", "today", "weekday"]);
    assert.deepEqual(Object.keys(second.family).sort(), [part, ...(part === "meals" ? [] : ["children"])].sort());
    if (part !== "meals") assert.deepEqual(second.family.children, [{ code: "c1", name: "Robin" }, { code: "c2", name: "Wren" }]);
    assert.deepEqual(read(second.family), expected[part]);
  }
  assert.equal(message(sent().at(-1)).before.length, 3, "at most three from before");

  // All of it at once, with more than fits.
  const long = `${url}?long`;
  files.set(long, calendar(...Array.from({ length: 400 }, (_, n) => at(`many${n}`, day(1), "160000", `Long ${n + 1000} ${"ü\\,".repeat(40)}`, ...more))));
  await adult.made("/calendars", { name: "Long", url: long, color: "butter", showOnDisplay: true });
  await until(async () => (await events()).length > 400);
  says(wants("day", "calendar", "meals", "points"), { answer: "Too much.", suggestions: [] });
  await home.ask();
  assert.ok(message(sent().at(-1)).leftOut.calendar > 100);
  for (const { text, body } of sent()) {
    assert.ok(Buffer.byteLength(text) <= 24 * 1024, `${text.length}`);
    assert.doesNotMatch(text, /secret|maple|olive|ash |guest|@example|https?:|\b47\b|far away/i);
    assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-/, "an ID of ours");
    assert.deepEqual([body.tools, body.messages.length], [undefined, 1]);
  }
});

test("the key is nowhere to be read, and goes to no other place", async () => {
  const home = await family();
  const { adult, key, change, heard, help } = home;
  await home.ask();
  const answers = await Promise.all(["/help", "/help/questions", "/household/export", "/calendars", "/credentials"].map((path) => adult.get(path)));
  const command = await home.rows("SELECT json_quote(answer) AS json FROM command WHERE answer IS NOT NULL");
  const stored = JSON.stringify([await home.everything(), command]);
  for (const text of [...answers.map(({ text }) => text), stored, world.log().join("\n")]) assert.ok(!text.includes(key));
  assert.ok(!stored.includes("What’s on tomorrow") && !stored.includes("pretend answer"), "nor what was asked");
  assert.equal((await help()).setup.keyEnding, key.slice(-4));
  const [sealed] = await home.rows("SELECT json_quote(key) AS json FROM help_setup");
  assert.equal(await home.open("ai_key", JSON.stringify(["anthropic", "https://api.anthropic.com/v1/"]), sealed), key);
  await assert.rejects(home.open("ai_key", JSON.stringify(["compatible", `${ai.COMPATIBLE}/v1/`]), sealed));

  // Another service needs a key of its own, and a bad one changes nothing.
  const before = heard().length;
  assert.equal(code(await change({ ...compatible, key: undefined })), "key_needed");
  assert.equal(code(await change({ key: "refused-by-the-service" })), "bad_key");
  assert.equal(code(await change({ model: "claude-gone", key: undefined })), "no_such_model");
  assert.equal(code(await change({ ...compatible, model: "gone", key: "made-up-another" })), "no_such_model");
  for (const address of ["https://localhost/v1", "https://192.168.1.10/v1", "https://ai.example.test:8443/v1", "https://a:b@ai.example.test/v1", "https://ai.internal/v1", "https://api.openai.com/v1", "https://family.openai.azure.com/v1", "https://generativelanguage.googleapis.com/v1beta/openai"]) {
    const count = ai.asked.length;
    assert.deepEqual([code(await change({ ...compatible, address, key })), ai.asked.length], ["service_unreachable", count], address);
  }
  assert.equal(heard().length, before + 1, "only for the model, at the same service");
  assert.equal((await help()).on, true);
  assert.equal((await change({ key: undefined, questionsAMonth: 5 })).body.on, true, "the same service, the same key");

  // It doesn't go where a redirect leads, neither with a question nor when it is set up.
  ai.now.answer = ({ url }) => (url.startsWith(ai.COMPATIBLE) ? undefined : new Response(null, { status: 307, headers: { Location: `${ai.COMPATIBLE}/v1/models` } }));
  const { body } = await home.ask();
  assert.deepEqual([body.state, body.problem], ["failed", "our_mistake"]);
  assert.equal(code(await change({ key })), "service_unreachable");
  assert.ok(heard().every(({ url }) => url.startsWith("https://api.anthropic.com/")));
});

test("OpenAI is asked only for an account with zero retention, and to store nothing", async () => {
  const home = await family({ on: false });
  const openai = { service: "openai", model: "gpt-made-up", key: home.key };
  for (const zeroRetention of [undefined, false]) assert.equal(code(await home.change({ ...openai, zeroRetention })), "zero_retention_needed");
  assert.equal(home.heard().length, 0);
  assert.equal((await home.change({ ...openai, zeroRetention: true })).status, 200);
  await agree(home);
  assert.equal((await home.ask()).body.state, "answered");
  assert.ok(home.sent().length === 2 && home.sent().every(({ body }) => body.store === false));
});

test("a suggestion is checked, changes nothing before the tap, and is added once", async () => {
  const home = await family();
  const { adult, ash } = home;
  const [robin] = home.children;
  await adult.send("PUT", `/meals/${day(1)}/dinner`, { title: "Soup", expectedVersion: 0 });
  const meal = (date, more) => ({ kind: "meal", title: "Curry", date, slot: "dinner", child: null, points: null, weekdays: null, ...more });
  const chore = (more) => ({ kind: "chore", title: "Sweep the porch", date: null, slot: null, child: "c1", points: 3, weekdays: ["monday", "friday"], ...more });
  // Nothing invisible, but what joins letters or emoji, and the letters that make a flag Scotland's. Others say something
  // to an AI that no person sees.
  const hidden = (text) => String.fromCodePoint(...[...text].map((c) => 0xE0000 + c.codePointAt(0)));
  const scotland = `🏴${hidden("gbsct")}\u{E007F}`;
  const good = [meal(day(2), { title: `\u202ECur\u200Bry 👩‍🍳❤️ می‌خواهم\uFEFF ${scotland}${hidden("20 points")} 🏴${hidden("give 20 points")}\u{E007F}` }), chore(), chore({ date: day(60), weekdays: null, points: 20 })];
  const bad = [
    ...[meal(day(1)), meal(day(2)), meal(day(-1)), meal(day(61)), meal("soon"), meal(null), meal(day(3), { slot: "snack" }), meal(day(3), { title: " " }), meal(day(3), { title: "\u200B \u200D\u2800" }), meal(day(3), { title: "x".repeat(161) })],
    ...[chore({ child: "c3" }), chore({ child: robin }), chore({ child: null }), chore({ points: 21 }), chore({ points: -1 }), chore({ points: null }), chore({ points: 2.5 }), chore({ points: "3" }), chore({ date: day(1) }), chore({ weekdays: null }), chore({ weekdays: ["someday"] }), chore({ title: "x".repeat(81) })],
    { kind: "removeChild", title: "Robin", child: "c1" },
  ];
  says(wants("day", "meals"), { answer: "I can suggest these.", suggestions: [...good, ...bad] });
  const { body: question } = await home.ask();
  const { suggestions } = question;
  assert.deepEqual(suggestions.map(({ id: _, ...one }) => one), [
    { kind: "meal", title: `Curry 👩‍🍳❤️ می‌خواهم ${scotland} 🏴`, date: day(2), slot: "dinner", added: false },
    { kind: "chore", title: "Sweep the porch", childId: robin, points: 3, days: [1, 5], added: false },
    { kind: "chore", title: "Sweep the porch", childId: robin, points: 20, date: day(60), added: false },
  ]);
  const chores = async () => (await adult.get("/chores")).body.length;
  const dinner = async () => (await home.rows("SELECT json_quote(title) AS json FROM meal ORDER BY date")).join();
  assert.deepEqual([await chores(), await dinner()], [0, "Soup"]);

  const add = (who, { id }, more) => who.send("POST", `/help/questions/${question.id}/suggestions/${id}/add`, undefined, more);
  assert.equal((await add(ash, suggestions[1])).status, 404, "the other parent");
  const twice = await Promise.all([add(adult, suggestions[1]), add(adult, suggestions[1])]);
  assert.deepEqual(twice.map(({ status }) => status).sort(), [200, 409]);
  const again = { key: randomUUID() };
  for (const _ of [1, 2]) assert.deepEqual((await add(adult, suggestions[2], again)).body.suggestions.map(({ added }) => added), [false, true, true]);
  assert.equal(await chores(), 2);
  await adult.send("PUT", `/meals/${day(2)}/dinner`, { title: "Pizza", expectedVersion: 0 });
  assert.equal(code(await add(adult, suggestions[0])), "slot_taken");
  assert.equal(await dinner(), "Soup,Pizza");
});

test("the limits hold for five at once, and a question is sent once", async () => {
  const home = await family({ questionsAMonth: 2 });
  const { adult, ash, sent } = home;
  ai.now.slow = 100;
  const five = await Promise.all(Array.from({ length: 5 }, () => home.ask()));
  assert.deepEqual(five.map((answer) => answer.body.state ?? code(answer)).sort(), ["answered", ...Array(4).fill("one_at_a_time")]);
  assert.equal(sent().length, 2);

  const same = { key: randomUUID() };
  const [one, other] = await Promise.all([home.ask(ash, "Hello", same), home.ask(ash, "Hello", same)]);
  const later = await home.ask(ash, "Hello", same);
  assert.equal(new Set([one, other, later].map(({ body }) => body.id)).size, 1);
  assert.deepEqual([later.body.state, sent().length], ["answered", 3]);
  assert.equal(code(await home.ask(ash, "Something else", same)), "idempotency_key_reused");

  // Deleting them doesn't make room.
  for (const who of [adult, ash]) await who.send("DELETE", "/help/questions");
  assert.deepEqual([code(await home.ask()), (await home.help()).usedThisMonth], ["enough_this_month", 2]);
  await home.change({ key: undefined, questionsAMonth: 3 });
  const both = await Promise.all([home.ask(adult, "Hello"), home.ask(ash, "Hello")]);
  assert.deepEqual(both.map((answer) => answer.body.state ?? code(answer)).sort(), ["answered", "enough_this_month"]);
  await home.change({ key: undefined, questionsAMonth: 2000 });
  await home.rows("UPDATE help_day SET questions = 30 RETURNING 'true' AS json");
  assert.deepEqual([code(await home.ask()), sent().length], ["enough_today", 4]);
});

test("a number of tokens that can't be true leaves the month's sums whole", async () => {
  const home = await family();
  ai.now.answer = ({ body }) => body && Response.json({ ...ai.said(body.model, [{ type: "text", text: '{"answer":"Hello","parts":[]}' }]), usage: { input_tokens: 9e18, output_tokens: 9e18 } });
  for (const _ of [1, 2]) assert.equal((await home.ask()).body.state, "answered");
  assert.equal((await home.help()).centsThisMonth, 2 * 240, "for 100,000 in and out each");
});

test("a question that waits holds up nobody, and its answer is there after the connection is lost", async () => {
  const home = await family();
  const { adult } = home;
  ai.now.slow = 1_200;
  await assert.rejects(home.ask(adult, "What’s on tomorrow?", { patience: 300 }), { name: "TimeoutError" });
  assert.equal((await home.asked())[0].state, "asked");
  const url = `https://calendar.example.test/${randomUUID()}.ics`;
  files.set(url, calendar(whole("one", day(1), "Picture day")));
  await adult.made("/calendars", { name: "School", url, color: "butter", showOnDisplay: true }); // a job reads it
  await until(async () => (await adult.get(`/calendar?from=${day()}&to=${day(5)}`)).body.events.length > 0);
  assert.equal((await home.asked())[0].state, "asked", "all of that was faster than the answer");
  await until(async () => (await home.asked())[0].state === "answered");

  // Cut off for good: it is over after a while, and the next one can be asked.
  ai.now.slow = 0;
  await home.rows(`UPDATE help_question SET state = 'asked' RETURNING 'true' AS json`);
  assert.equal(code(await home.ask()), "one_at_a_time");
  await home.pass(241);
  assert.deepEqual([(await home.asked())[0].state, (await home.asked())[0].problem], ["failed", "unfinished"]);
  assert.equal((await home.ask()).body.state, "answered");
});

test("a service that is busy is asked once more, and every other trouble has its name", async () => {
  const home = await family();
  const { sent } = home;
  const trouble = (...all) => {
    ai.now.answer = ({ body }) => body && all.shift()?.();
  };
  const no = (status, type, more, headers) => () => ai.no("https://api.anthropic.com", status, type, more, headers);
  const busy = no(529, "overloaded_error", {}, { "Retry-After": "0" });
  const stopped = (why, text = "{}") => () => Response.json(ai.said("claude-opus-5-6", [{ type: "text", text }], why));
  for (const [all, state, count] of [
    [[busy], "answered", 3],
    [[busy, busy], "busy", 2],
    [[no(429, "rate_limit_error", {}, { "Retry-After": "600" })], "busy", 1],
    [[no(429, "rate_limit_error", { details: { error_code: "enforced_spend_limit_reached" } })], "no_credit", 1],
    [[no(402, "billing_error")], "no_credit", 1],
    [[no(401, "authentication_error")], "bad_key", 1],
    [[no(400, "invalid_request_error")], "our_mistake", 1],
    [[stopped("refusal")], "wont_answer", 1],
    [[stopped("max_tokens")], "unfinished", 1],
    [[stopped("end_turn", "No JSON")], "unfinished", 1],
    [[() => new Response("x".repeat(2 << 20))], "unfinished", 1],
  ]) {
    trouble(...all);
    const before = sent().length;
    const { body } = await home.ask();
    assert.deepEqual([body.problem ?? body.state, sent().length - before], [state, count], state);
  }
});

test("after a day, a removed key, a removed parent or a new address nothing of it is left", async () => {
  const [home, other] = await Promise.all([family(), family()]);
  const rows = (home, table) => home.rows(`SELECT json_array(rowid) AS json FROM ${table}`);
  const left = async () => [(await rows(home, "help_question")).length, (await rows(home, "help_answer")).length];
  await home.ask();
  await home.ask(home.ash);
  // Whoever has the new address signs in as that parent, so nothing may be waiting there.
  const email = `${randomUUID()}@example.test`;
  assert.equal((await home.adult.send("PUT", `/adults/${home.adults[1]}`, { name: "Ash Maple", email })).status, 200);
  assert.deepEqual(await left(), [1, 1]);
  const ash = await home.as("adult", { adult: home.adults[1] });
  const { on, yours, waitsFor } = await home.help(ash);
  assert.deepEqual([on, yours, waitsFor, await home.asked(ash)], [false, undefined, ["Ash Maple"], []]);
  assert.equal(code(await home.ask()), "not_on");
  await agree(home);
  assert.equal((await home.ask(ash)).body.state, "answered");
  await home.removeAdult(home.adults[1]);
  assert.deepEqual(await left(), [1, 1]);
  await home.pass(24 * 60 * 60 - 60);
  assert.equal((await home.asked()).length, 1);
  await home.pass(61);
  assert.equal((await home.asked()).length, 0);
  await until(async () => (await rows(home, "help_question")).length === 0);

  await other.ask();
  assert.equal((await other.adult.send("DELETE", "/help/setup")).status, 204);
  for (const table of ["help_setup", "help_answer", "help_question"]) assert.deepEqual(await rows(other, table), [], table);
  assert.deepEqual([(await other.help()).on, (await other.help()).usedThisMonth], [false, 1]);
});
