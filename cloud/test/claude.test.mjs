// A parent's own Claude at /mcp: who gets in, that nothing is told before every parent's yes, that no family sees
// another, that a proposal changes nothing before a parent's tap, and the limits.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { audience, claudeAudience } from "../local/outside/access.mjs";
import { at, calendar, day, files } from "../local/outside/calendar.mjs";
import { agree } from "../local/things/claude.mjs";
import { make as makeTvs } from "../local/things/tvs.mjs";
import { SITE, claudeToken, here, start, token } from "../local/world.mjs";
import { SCOPES } from "../local/contract.mjs";

const world = await start();
after(() => world.close());
const code = (answer) => answer.body?.error?.code;
const OFF = /switched off/;

let families = 0;
/** Two parents and two children, with Claude on for them if it is `on`. */
async function family({ on = true, name = "Maple", at = world, children = ["Robin Maple", "Wren"] } = {}) {
  const n = families++;
  const [olive, ash] = [`olive${n}@example.test`, `ash${n}@example.test`];
  const home = await at.family({ name: `${name} House`, adults: [[`Olive ${name}`, olive], [`Ash ${name}`, ash]], children });
  const [adult, other] = await Promise.all(home.adults.map((adult) => home.as("adult", { adult })));
  if (on) await agree(home);
  const claude = async (who = adult) => (await who.get("/claude")).body;
  const say = (who, yes, terms = 1) => who.send("PUT", "/claude/answer", { yes, terms });
  const waiting = async () => (await adult.get("/claude/proposals")).body.proposals;
  const add = (who, proposal, { id }, more) => who.send("POST", `/claude/proposals/${proposal.id}/entries/${id}/add`, undefined, more);
  return Object.assign(home, { email: olive, ashs: ash, adult, ash: other, state: claude, say, waiting, add });
}
const list = (signed, more) => world.claude(signed, "tools/list", {}, more);
const meal = (days, title = "Curry", slot = "dinner") => ({ date: day(days), slot, title });
const chore = (more) => ({ child: "c1", name: "Robin", title: "Sweep the porch", points: 3, weekdays: ["monday", "friday"], ...more });

test("only a parent whom Access vouches for at this address gets in, and with that token nowhere else", async () => {
  const home = await family();
  const { email, adult } = home;
  const now = Math.floor(Date.now() / 1000);
  const claims = (changed) => claudeToken(email, { claims: changed });
  const good = claudeToken(email);
  const [header, , signature] = good.split(".");
  const bad = {
    "no token": undefined,
    "not a token": "x.y.z",
    "for the pages": token(email),
    "for both": claims({ aud: [claudeAudience, audience] }),
    "for another app": claims({ aud: ["another"] }),
    "not as a list": claims({ aud: claudeAudience }),
    "from another team": claims({ iss: "https://another.cloudflareaccess.com" }),
    "signed by someone else": claudeToken(email, { key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey }),
    "a key nobody has": claudeToken(email, { header: { kid: "three" } }),
    "another algorithm": claudeToken(email, { header: { alg: "HS256" } }),
    "no signature": `${claudeToken(email, { header: { alg: "none" } }).split(".").slice(0, 2).join(".")}.`,
    "a good signature on other words": [header, claudeToken(home.ashs).split(".")[1], signature].join("."),
    "expired": claims({ iat: now - 60, exp: now - 30 }),
    "made later": claims({ iat: now + 60 }),
    "not good yet": claims({ nbf: now + 60 }),
    ...Object.fromEntries(["iss", "aud", "iat", "exp"].map((name) => [`without ${name}`, claims({ [name]: undefined })])),
    "nobody's": claudeToken(undefined),
    "an empty address": claudeToken(""),
  };
  // Who they are in every other place counts for nothing here.
  const assistant = await home.as("assistant", { scopes: SCOPES });
  const elsewhere = [{}, { Authorization: `Bearer ${good}` }, { Authorization: `Bearer ${assistant.secret}` }, { Cookie: `CF_Authorization=${good}; ${adult.cookie}`, "Cf-Access-Authenticated-User-Email": email }];
  for (const [why, signed] of Object.entries(bad)) assert.deepEqual([(await list(signed)).status, why], [401, why]);
  for (const headers of elsewhere) assert.equal((await list(undefined, { headers })).status, 401, JSON.stringify(headers));

  // It is good until it runs out, more than once.
  const older = claims({ iat: now - 900, nbf: now - 900, exp: now + 60 });
  for (const signed of [good, good, older, claudeToken(` ${email.toUpperCase()}`)]) {
    const { status, body } = await list(signed);
    assert.deepEqual([status, body.result?.tools.length], [200, 8]);
  }
  for (const headers of [{ Origin: SITE }, { Origin: "null" }, { "Sec-Fetch-Site": "same-origin" }, { "Sec-Fetch-Site": "cross-site" }]) {
    assert.equal(code(await list(good, { headers })), "cross_origin", JSON.stringify(headers));
  }
  const get = await world.send("GET", "/mcp", { headers: { "Cf-Access-Jwt-Assertion": good } });
  assert.deepEqual([get.status, code(get)], [405, "method_not_allowed"]);
  assert.equal(code(await list(good, { body: "x".repeat(64 * 1024 + 1) })), "too_large");

  // A stranger isn't asked to sign in again and again.
  for (const nobody of [`x${email}`, `${email}.example`]) assert.deepEqual([(await list(claudeToken(nobody))).status, code(await list(claudeToken(nobody)))], [403, "no_adult"]);
  assert.equal((await list(claudeToken(home.ashs))).status, 200);
  await home.removeAdult(home.adults[1]);
  assert.equal(code(await list(claudeToken(home.ashs))), "no_adult", "removed a moment ago");

  // Neither this token nor an assistant's key opens the other's door.
  assert.equal((await world.signIn(good)).headers.get("Location"), "/login?error=sign_in_failed");
  for (const headers of [{ "Cf-Access-Jwt-Assertion": good }, { Authorization: `Bearer ${good}` }]) assert.equal((await world.send("GET", "/api/today", { headers })).status, 401);
});

test("without an application of its own at Access, nobody gets in and the pages say so", async () => {
  const on = (more) => start({ config: { ...here.config, vars: { ...here.config.vars, ...more } }, secrets: here.secrets });
  for (const closed of await Promise.all(["", audience].map((ACCESS_CLAUDE_AUDIENCE) => on({ ACCESS_CLAUDE_AUDIENCE })))) {
    try {
      const { email, adult, state, say } = await family({ on: false, at: closed });
      for (const signed of [claudeToken(email), token(email), claudeToken(email, { claims: { aud: [""] } }), undefined]) assert.equal((await closed.claude(signed, "tools/list", {})).status, 404);
      assert.equal((await closed.send("GET", "/mcp")).status, 404, "nor is it a page of the app");
      const { available, on } = await state();
      assert.deepEqual([available, on], [false, false]);
      assert.deepEqual([code(await say(adult, true)), (await say(adult, false)).status], ["not_available", 200], "a no always counts");
    } finally {
      await closed.close();
    }
  }
});

test("nothing is told or proposed before every parent's yes, nor after one no", async () => {
  const home = await family({ on: false });
  const { adult, ash, state, say, waiting } = home;
  const propose = () => home.claude("propose_meals", { meals: [meal(2)] });
  const off = async (why) => {
    for (const tool of ["day", "proposals"]) assert.match(await home.claude(tool), OFF, why);
    assert.match(await propose(), OFF, why);
    assert.deepEqual([(await state()).on, await waiting()], [false, []], why);
  };
  await off("nobody said anything");
  await say(adult, true);
  await off("one is missing");
  assert.deepEqual([(await state()).yours, (await state()).waitsFor, (await state(ash)).yours], ["yes", ["Ash Maple"], undefined]);
  assert.equal(code(await say(ash, true, 2)), "other_terms");
  await off("yes to other words");
  await say(ash, true);
  assert.ok((await state()).on && (await state()).since && !(await state()).lastAsked);
  assert.equal((await home.claude("day")).today, day());
  assert.equal((await state(ash)).lastAsked.name, "Olive Maple");
  assert.equal((await propose()).nowWaiting, 1);
  const [proposal] = await waiting();

  assert.equal((await say(ash, false, 7)).status, 200, "a no always counts");
  await off("one took it back");
  assert.equal((await home.add(adult, proposal, proposal.entries[0])).status, 404);
  await say(ash, true);
  assert.deepEqual([(await state()).on, await waiting()], [true, []], "what waited is gone");

  const { id } = await adult.made("/adults", { name: "Cora", email: `${randomUUID()}@example.test` });
  await off("a new parent");
  await home.removeAdult(id);
  assert.equal((await state()).on, true);
  await home.rows("UPDATE claude_yes SET terms = 0 RETURNING 'true' AS json");
  await off("the words changed");
  assert.equal((await state()).yours, "old");
});

test("a yes counts for the words on the page", async () => {
  const words = readFileSync(new URL("../../web/src/routes/claude/terms.ts", import.meta.url), "utf8");
  const { terms } = await (await family({ on: false })).state();
  assert.equal(Number(/^export const TERMS = (\d+);$/m.exec(words)?.[1]), terms, "raise both when the words change");
});

test("no family sees a word of another over any tool, and nothing that the page doesn't name", async () => {
  /** Everything that a family can have, with its own word in it. */
  const full = async (name) => {
    const home = await family({ name, children: [`Robin ${name}`, `Wren ${name}`] });
    const { adult } = home;
    const url = `https://calendar.example.test/${randomUUID()}.ics`;
    const secret = [`LOCATION:Secret ${name} Street`, "DESCRIPTION:A secret note", "ATTENDEE;CN=Secret Guest:mailto:guest@example.test"];
    files.set(url, calendar(at("one", day(1), "160000", `Swimming ${name}\u202E\u200B`, ...secret), at("two", day(2), "100000", "Secret visit", "CLASS:PRIVATE")));
    files.set(`${url}?adults`, calendar(at("three", day(1), "170000", "Secret surprise")));
    await adult.made("/calendars", { name: `Secret ${name}`, url, color: "butter", showOnDisplay: true });
    await adult.made("/calendars", { name: "Not on the wall", url: `${url}?adults`, color: "sky", showOnDisplay: false });
    const [childId] = home.children;
    await adult.made("/chores", { childId, title: `Feed the ${name} cat`, points: 5 });
    await adult.send("PUT", `/meals/${day()}/dinner`, { title: `Soup ${name}`, note: `With ${name} bread`, expectedVersion: 0 });
    await makeTvs({ home, adult, childId });
    await adult.made("/rewards", { title: `A ${name} game`, cost: 5, kind: "item" });
    await adult.send("PUT", `/children/${childId}/allowed-hours`, { allowedHours: { schoolNight: { start: "00:00", end: "23:59" }, weekend: { start: "00:00", end: "23:59" } } });
    await adult.post(`/children/${childId}/screen-time/grant`, { minutes: 45 });
    await adult.post(`/children/${childId}/screen-time/grant`, { minutes: 60, startNow: true });
    for (const end = Date.now() + 10_000; (await adult.get(`/calendar?from=${day()}&to=${day(5)}`)).body.events.length < 3; await wait(20)) assert.ok(Date.now() < end);
    return home;
  };
  const [maple, harbor] = await Promise.all(["Maple", "Harbor"].map(full));
  const { tools } = (await list(claudeToken(maple.email))).body.result;
  const sent = {
    propose_meals: (name) => ({ meals: [meal(3, `Curry ${name}`)] }),
    propose_chores: (name) => ({ chores: [chore({ title: `Sweep the ${name} porch` })] }),
  };
  // Those that propose first, so that `proposals` has something to tell.
  const names = tools.map(({ name }) => name).sort((a, b) => b.startsWith("propose_") - a.startsWith("propose_"));
  assert.deepEqual([...names].sort(), ["calendar", "day", "meals", "points", "proposals", "propose_chores", "propose_meals", "time"], "a new one has to be thought about here");
  const told = {};
  for (const name of names) {
    for (const [home, own, other] of [[maple, "Maple", "Harbor"], [harbor, "Harbor", "Maple"]]) {
      const answer = await home.claude(name, sent[name]?.(own));
      const text = JSON.stringify(answer);
      assert.equal(typeof answer, "object", `${name}: ${text}`);
      assert.doesNotMatch(text, new RegExp(other, "i"), name);
      assert.doesNotMatch(text, /secret|olive|ash |guest|@|https?:|\bden\b|playroom|house|\u202E|\u200B/i, name);
      assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-/, `${name}: an ID of ours`);
      told[name] = answer;
    }
  }
  assert.deepEqual(told.calendar.calendar.events, [
    { title: "Swimming Harbor", allDay: false, from: `${day(1)} 16:00`, to: `${day(1)} 17:00`, for: [] },
    { title: null, allDay: false, from: `${day(2)} 10:00`, to: `${day(2)} 11:00`, for: [] },
  ]);
  assert.deepEqual(told.day.children, [{ code: "c1", name: "Robin" }, { code: "c2", name: "Wren" }]);
  assert.deepEqual(told.proposals.proposals.map(({ from, entries: [{ title, state }] }) => [from, title, state]), [
    ["this person's Claude", "Sweep the Harbor porch", "waits for a parent"],
    ["this person's Claude", "Curry Harbor", "waits for a parent"],
  ]);
  const [robin, wren] = told.time.children;
  assert.deepEqual([robin.ipad.savedMinutes, robin.tv.savedMinutes, robin.allowedHours.now.open], [45, 60, true]);
  assert.match(robin.ipad.openUntil, /^\d{4}-\d\d-\d\d \d\d:\d\d$/);
  assert.deepEqual(wren, { code: "c2", name: "Wren", ipad: { savedMinutes: 0, openUntil: null }, tv: { savedMinutes: 0, watchingUntil: null }, allowedHours: null });
  assert.deepEqual([(await maple.waiting()).length, (await harbor.waiting()).length], [2, 2]);

  // What isn't in its table is refused, and with it any try to name another family.
  for (const args of [{ household: harbor.household }, { date: "tomorrow" }, { date: day(100) }]) assert.equal(typeof (await maple.claude("day", args)), "string");
  // The calendar keeps nothing from before yesterday, so "nothing was on" would be wrong.
  for (const from of [-2, 91]) assert.match(await maple.claude("calendar", { from: day(from) }), /from yesterday to 90 days ahead/);
  assert.equal((await maple.claude("calendar", { from: day(-1), to: day(-1) })).calendar.from, day(-1));
  assert.equal(typeof (await maple.claude("propose_chores", { chores: [chore({ childId: harbor.children[0] })] })), "string");
});

test("a proposal changes nothing before a parent's tap, and is looked at once more with it", async () => {
  const home = await family();
  const harbor = await family({ name: "Harbor" });
  const { adult, ash, waiting, add } = home;
  const [robin, wren] = home.children;
  await adult.send("PUT", `/meals/${day(1)}/dinner`, { title: "Soup", expectedVersion: 0 });
  await adult.made("/chores", { childId: robin, title: "Feed the cat", points: 5, days: [1] });
  const others = await Promise.all(["display", "device", "device-web", "service", "assistant"].map((kind) => home.as(kind, { scopes: SCOPES })));
  const mine = async () => Object.fromEntries(Object.entries(await home.everything()).filter(([name]) => !name.startsWith("claude_")));
  const before = await mine();

  const some = { meals: [meal(2), meal(1), meal(2, "Pie"), meal(3, "\u202ECur\u200Bry"), meal(-1), meal(61), meal(4), meal(5)] };
  const first = await home.claude("propose_meals", some);
  assert.deepEqual([first.nowWaiting, first.waitedAlready, first.notProposed.map(({ entry }) => entry)], [4, 0, [2, 3, 5, 6]]);
  assert.match(first.next, /A parent has to/);
  const again = await home.claude("propose_meals", { meals: [meal(2), meal(3)] }, home.ashs);
  assert.deepEqual([again.nowWaiting, again.waitedAlready], [0, 2], "the one that is there");
  const chores = [chore(), chore({ weekdays: ["friday"] }), chore({ child: "c2" }), chore({ child: "c3" }), chore({ title: "feed  the CAT", weekdays: ["monday"] }), chore({ points: 21 }), chore({ child: "c2", name: "wren", weekdays: undefined, date: day(2) })];
  const second = await home.claude("propose_chores", { chores }, home.ashs);
  assert.deepEqual([second.nowWaiting, second.notProposed.map(({ entry }) => entry)], [2, [2, 3, 4, 5, 6]]);
  assert.deepEqual(await mine(), before);

  const [meals, toDo] = await waiting();
  assert.deepEqual([meals.name, toDo.name], ["Olive Maple", "Ash Maple"]);
  assert.deepEqual(meals.entries.map(({ id: _, ...one }) => one), [2, 3, 4, 5].map((days) => ({ kind: "meal", title: "Curry", date: day(days), slot: "dinner", added: false })));
  assert.deepEqual(toDo.entries.map(({ id: _, ...one }) => one), [
    { kind: "chore", title: "Sweep the porch", childId: robin, points: 3, days: [1, 5], added: false },
    { kind: "chore", title: "Sweep the porch", childId: wren, points: 3, date: day(2), added: false },
  ]);

  const [curry, taken, over, last] = meals.entries;
  for (const who of others) assert.equal((await add(who, meals, curry)).status, 403, who.kind);
  assert.equal((await add(harbor.adult, meals, curry)).status, 404);
  assert.equal((await harbor.adult.send("DELETE", `/claude/proposals/${meals.id}`)).status, 404);
  assert.deepEqual(await mine(), before);
  const twice = await Promise.all([add(adult, meals, curry), add(ash, meals, curry)]);
  assert.deepEqual(twice.map(({ status }) => status).sort(), [204, 409]);
  assert.equal(code(twice.find(({ status }) => status === 409)), "already_added");
  assert.equal((await home.rows("SELECT json_quote(title) AS json FROM meal")).length, 2);

  // What has changed since then is told in the list, and holds at the tap.
  await adult.send("PUT", `/meals/${day(3)}/dinner`, { title: "Pizza", expectedVersion: 0 });
  await adult.made("/chores", { childId: robin, title: "sweep the porch", points: 1, days: [5] });
  assert.equal((await adult.send("PATCH", `/children/${wren}`, { name: "Wren", archived: true, expectedVersion: 1 })).status, 200);
  const problems = async () => (await waiting()).flatMap(({ entries }) => entries.map(({ problem }) => problem));
  assert.deepEqual(await problems(), [undefined, "slot_taken", undefined, undefined, "already_there", "child_gone"]);
  for (const [proposal, entry, why] of [[meals, taken, "slot_taken"], [toDo, toDo.entries[0], "already_there"], [toDo, toDo.entries[1], "child_gone"]]) assert.equal(code(await add(adult, proposal, entry)), why);

  // One that nobody can read any more doesn't take the others with it.
  await home.rows(`UPDATE claude_proposal SET entries = 'x' WHERE id = '${toDo.id}' RETURNING 'true' AS json`);
  assert.deepEqual((await waiting()).map(({ id }) => id), [meals.id]);
  assert.equal((await home.claude("proposals")).proposals.length, 1);
  await home.pass(5 * 86_400);
  assert.equal(code(await add(adult, meals, over)), "day_over");
  assert.equal((await add(adult, meals, last)).status, 204);
  const { status } = await adult.send("DELETE", `/claude/proposals/${meals.id}`);
  assert.deepEqual([status, await waiting(), (await add(adult, meals, taken)).status], [204, [], 404]);

  // Five wait at most, for seven days. One with only days is over after the last of them.
  const more = (n) => home.claude("propose_chores", { chores: [chore({ title: `Chore ${n}` })] });
  for (const n of [1, 2, 3, 4, 5]) assert.equal((await more(n)).nowWaiting, 1);
  assert.match(await more(6), /five proposals wait/);
  assert.equal((await more(5)).waitedAlready, 1);
  await home.pass(7 * 86_400);
  assert.deepEqual([await waiting(), (await home.claude("proposals")).proposals], [[], []]);
});

test("there is a limit to messages, to proposals and to what they read, and the log has no word of any family", async () => {
  const home = await family();
  const signed = claudeToken(home.email);
  await home.claude("day");
  const [rows] = await home.rows("SELECT json(rows) AS json FROM claude_use");
  assert.ok(rows > 3 && rows < 1000, `a look read ${rows} rows`);
  await home.pass(3600 - (Math.floor(Date.now() / 1000) % 3600)); // an hour begins, so no other does while this runs
  await home.claude("day");
  const used = (set) => home.rows(`UPDATE claude_use SET ${set} RETURNING 'true' AS json`);
  const over = async (set, why, hello, look = why) => {
    await used(set);
    assert.match(String(await home.claude("propose_meals", { meals: [meal(2)] })), why);
    const { status, headers } = await list(signed);
    assert.deepEqual([status, headers.get("Retry-After")], hello === 429 ? [429, "60"] : [200, null], set);
    const looked = await home.claude("day");
    assert.match(typeof looked === "string" ? looked : "looked", look);
    await used("in_minute = 0, in_hour = 0, proposed = 0, rows = 0");
  };
  await over("in_minute = 60", /one minute/, 429);
  await over("in_hour = 600", /one hour/, 429);
  await over("proposed = 30", /too many proposals/, 200, /^looked$/);
  await over("rows = 1000000", /in one day/, 200);
  assert.deepEqual(await home.waiting(), []);
  // The other parent's Claude has a minute of its own, and the same day.
  await used("in_minute = 60, rows = 600000");
  assert.equal(typeof (await home.claude("day", {}, home.ashs)), "object");
  await used("in_minute = 0, rows = 600000");
  assert.match(await home.claude("day", {}, home.ashs), /in one day/);
  await home.pass(86_400);
  assert.equal(typeof (await home.claude("day")), "object", "the next day");

  await list(claudeToken("marmalade@example.test"));
  await home.claude("calendar", { from: "marmalade" });
  await world.claude(signed, "tools/call", { name: "marmalade", arguments: {} });
  await world.claude(signed, "marmalade", {});
  const lines = world.log();
  const ours = lines.filter((line) => line.startsWith("mcp"));
  assert.deepEqual(ours.filter((line) => !/^mcp(_[a-z]+)* \d{3} \d+ms \w+ \d+B \d+B$/.test(line)), []);
  assert.ok(ours.some((line) => /^mcp_day 200 \d+ms told [1-9]\d*B [1-9]\d*B$/.test(line)), ours.at(-1));
  assert.doesNotMatch(lines.join("\n"), /marmalade|maple|harbor|robin|wren|olive|curry|porch|swimming|@/i);
});

test("both generations of the protocol get the same answer", async () => {
  const home = await family();
  const signed = claudeToken(home.email);
  const { body: { result } } = await world.claude(signed, "initialize", { protocolVersion: "2025-11-25", capabilities: {}, clientInfo: { name: "made up", version: "1" } });
  assert.deepEqual([result.protocolVersion, result.capabilities], ["2025-11-25", { tools: {} }]);
  assert.ok(result.instructions.length > 500 && result.instructions.length < 4096 && !result.instructions.includes("{"));
  const _meta = { "io.modelcontextprotocol/protocolVersion": "2026-07-28", "io.modelcontextprotocol/clientCapabilities": {} };
  const headers = { "MCP-Protocol-Version": "2026-07-28", "Mcp-Method": "tools/call", "Mcp-Name": "day" };
  const { status, body } = await world.claude(signed, "tools/call", { name: "day", _meta }, { headers });
  assert.deepEqual([status, JSON.parse(body.result.content[0].text)], [200, await home.claude("day")]);
  assert.equal((await world.claude(signed, "tools/call", { name: "day", _meta }, { headers: { ...headers, "Mcp-Name": "time" } })).status, 400);
});
