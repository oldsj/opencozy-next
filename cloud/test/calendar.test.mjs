// Calendars from elsewhere: a link stays secret and leads nowhere it shouldn't, and the house changes only
// what is its own. What is in a file, and when it repeats: crates/rules/tests/calendar_files.rs.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import * as outside from "../local/outside/calendar.mjs";
import { start } from "../local/world.mjs";

const { at, calendar, day, files, whole } = outside;
const world = await start();
after(() => world.close());
const code = (answer) => answer.body?.error?.code;
const until = async (done) => {
  for (const end = Date.now() + 10_000; ; await wait(20)) {
    const found = await done();
    if (found) return found;
    assert.ok(Date.now() < end, "it never happened");
  }
};

let families = 0;
async function family() {
  const home = await world.family({ name: "Maple House", adults: [["Olive", `calendar${families++}@example.test`]], children: ["Robin", "Wren"] });
  const adult = await home.as("adult");
  const about = { color: "sky", showOnDisplay: true };
  return Object.assign(home, {
    adult,
    link: (url, more) => adult.post("/calendars", { name: "School", url, ...about, ...more }),
    source: async (id) => (await adult.get("/calendars")).body.calendars.find((one) => one.id === id),
    shown: async (who = adult) => (await who.get(`/calendar?from=${day()}&to=${day(8)}`)).body,
  });
}
const titles = ({ events }) => events.map(({ title }) => title);

test("a link is fetched again and again, and nobody ever sees it", async () => {
  const home = await family();
  const { adult, children: [robin, wren] } = home;
  const secret = "s3cret-t0ken";
  const url = `https://calendar.example.test/${secret}/home.ics`;
  const picnic = (title) => whole("picnic", day(2), title, "LOCATION:The lake", "DESCRIPTION:Bring a hat");
  const lessons = at("lesson", day(-7), "170000", "Lesson", "RRULE:FREQ=DAILY");
  files.set(url, calendar(picnic("Picnic"), lessons));
  const wall = await home.as("display", { scopes: ["today", "calendar"] });
  const hears = await wall.listen();
  const added = await home.link(url.replace("https:", "WebCal:"));
  assert.equal(added.status, 201, added.text);
  const { id } = added.body;
  await until(async () => (await home.source(id)).lastSyncAt);
  assert.equal(code(await home.link(url)), "calendar_exists");
  const week = await home.shown(wall);
  assert.deepEqual([week.outdated, week.events.length], [[], 9]);
  assert.deepEqual(titles(week).slice(1, 5), ["Lesson", "Picnic", "Lesson", "Lesson"], "whole days first");
  assert.match(week.events[0].start, new RegExp(`^${day()}T17:00:00-0[45]:00$`));

  // Who it is for stays when the calendar comes anew, and one time can differ from the others.
  const [first, , , second] = week.events;
  const choose = async (event, children, scope) => assert.equal((await adult.send("PUT", `/calendar/events/${event.id}/children`, { children, scope })).status, 200);
  await choose(first, [robin], "series");
  await choose(second, [wren], "occurrence");
  assert.equal((await adult.get(`/calendar/events/${second.id}`)).body.recurring, true);
  await hears.heard();
  files.set(url, calendar(picnic("Picnic at the lake"), lessons));
  await home.pass(30 * 60);
  const next = await until(async () => {
    const now = await home.shown();
    return titles(now).includes("Picnic at the lake") && now;
  });
  assert.deepEqual(next.events.slice(0, 5).map(({ children }) => children), [[robin], [robin], [], [wren], [robin]]);
  assert.deepEqual(await hears.heard(), [{ topic: "calendar" }]);

  // When it doesn't work, the old events stay, and each try waits longer than the last.
  const times = () => outside.asked.filter((one) => one === url).length;
  files.set(url, () => new Response(`Sorry about ${secret}`, { status: 503 }));
  await home.pass(30 * 60);
  const broken = await until(async () => {
    const now = await home.source(id);
    return now.error && now;
  });
  assert.deepEqual([broken.status, broken.error], ["error", "timeout"]);
  const before = times();
  await home.pass(5 * 60);
  await until(() => times() === before + 1);
  await home.pass(5 * 60);
  await wait(200);
  assert.equal(times(), before + 1, "the second time it waits for ten minutes");
  await home.pass(3 * 60 * 60);
  const old = await home.shown(wall);
  assert.deepEqual([old.events.length, old.outdated.map(({ calendar }) => calendar.id)], [9, [id]]);

  // Neither the address, nor what we don't need of the file, is anywhere.
  const all = JSON.stringify([await home.everything(), world.log(), added.body, old, await home.source(id)]);
  for (const word of [secret, "calendar.example.test", "lake/", "The lake", "hat"]) assert.ok(!all.includes(word), word);
  assert.equal((await adult.send("DELETE", `/calendars/${id}?expectedVersion=1`)).status, 204);
  assert.deepEqual(titles(await home.shown()), []);
  assert.deepEqual(await home.rows("SELECT json_quote(event) AS json FROM calendar_choice"), []);
});

test("a link leads only to a calendar out in the world", async () => {
  const home = await family();
  const before = outside.asked.length;
  for (const url of [
    "http://calendar.example.test/a.ics",
    "ftp://calendar.example.test/a.ics",
    "https://olive:password@calendar.example.test/a.ics",
    "https://olive@calendar.example.test/a.ics",
    "https://calendar.example.test:8443/a.ics",
    "https://192.0.2.1/a.ics",
    "https://3221225985/a.ics",
    "https://0x7f.1/a.ics",
    "https://[::1]/a.ics",
    "https://localhost/a.ics",
    "https://router/a.ics",
    "https://printer.local/a.ics",
    "https://nas.home.arpa/a.ics",
    "https://db.INTERNAL/a.ics",
    "https://printer.local./a.ics",
    "webcal://localhost/a.ics",
    "calendar",
  ]) {
    assert.deepEqual([url, code(await home.link(url))], [url, "invalid_link"]);
  }
  assert.equal(outside.asked.length, before);

  // Where an address sends us on is checked the same way, and what isn't a calendar says nothing.
  const [here, moved] = outside.address;
  const to = (location) => () => new Response(null, { status: 302, headers: { Location: location } });
  const good = calendar(whole("a", day(1), "Picnic"));
  files.set(`${here}/one`, to("/two")).set(`${here}/two`, to(`${moved}/three`)).set(`${moved}/three`, good);
  files.set(`${here}/loop`, to("/loop"));
  files.set(`${here}/inside`, to("https://router.local/admin")).set(`${here}/plain`, to(`${moved.replace("https", "http")}/three`));
  files.set(`${here}/page`, "<html>The password is swordfish</html>").set(`${here}/half`, good.slice(0, -9));
  files.set(`${here}/huge`, () => new Response("x".repeat(6 * 1024 * 1024)));
  files.set(`${here}/closed`, () => new Response("swordfish", { status: 403 }));
  const results = { one: undefined, loop: "invalid_calendar", inside: "invalid_calendar", plain: "invalid_calendar", page: "invalid_calendar", half: "invalid_calendar", huge: "too_large", closed: "access_denied", nothing: "not_found" };
  for (const [name, error] of Object.entries(results)) {
    const { id } = (await home.link(`${here}/${name}`)).body;
    const now = await until(async () => {
      const now = await home.source(id);
      return (now.lastSyncAt || now.error) && now;
    });
    assert.deepEqual([name, now.error], [name, error]);
  }
  assert.equal(outside.asked.filter((url) => url === `${here}/loop`).length, 4);
  assert.ok(!outside.asked.some((url) => /router|http:/.test(url)));
  assert.ok(!JSON.stringify([await home.everything(), world.log()]).includes("swordfish"));

  // Nobody makes us fetch all day long, by adding a link and taking it away.
  let last;
  for (let n = 0; n < 12; n++) {
    last = await home.link(`${here}/more/${n}`);
    if (last.status === 201) await home.adult.send("DELETE", `/calendars/${last.body.id}?expectedVersion=1`);
  }
  assert.equal(last.status, 429, last.text);
  await home.pass(60 * 60 + 1);
  assert.equal((await home.link(`${here}/later`)).status, 201);
});

test("the house replaces only its own calendar, for the days it names, and is missed after three hours", async () => {
  const home = await family();
  const house = await home.as("service", { scopes: ["calendar:report"] });
  const wall = await home.as("display", { scopes: ["today", "calendar"] });
  const { body: { id } } = await home.adult.post("/calendars/house", { name: "Family", key: "family", color: "teal", showOnDisplay: true });
  const { body: linked } = await home.link("https://calendar.example.test/school.ics");
  await until(async () => (await home.source(linked.id)).lastSyncAt);
  const school = titles(await home.shown());
  await home.adult.send("PATCH", `/calendars/${linked.id}`, { name: "family", color: "sky", showOnDisplay: false, expectedVersion: 1 });

  const event = (title, from, to = from + 1) => ({ uid: title, title, start: day(from), end: day(to) });
  const send = (from, to, allDay, more) => house.post("/house/calendar", { calendar: "family", from: day(from), to: day(to), timed: [], allDay, ...more });
  for (const key of ["school", "nobody", linked.id]) {
    const answer = await send(0, 7, [], { calendar: key });
    assert.deepEqual([answer.status, code(answer)], [404, "unknown_calendar"]);
  }
  for (const [from, to] of [[-2, 3], [3, 3], [0, 43], [80, 100]]) assert.equal(code(await send(from, to, [])), "invalid_span", `${from} to ${to}`);
  const bad = [[event("Late", 7)], [event("Backwards", 3, 2)], [event("Twice", 3), event("Twice", 3)]];
  for (const events of bad) assert.equal(code(await send(0, 7, events)), "invalid_event");
  const evening = { uid: "a", start: `${day(1)}T23:00:00Z`, end: `${day(1)}T22:00:00Z` };
  assert.equal(code(await send(0, 7, [], { timed: [evening] })), "invalid_event");

  assert.equal((await send(0, 7, [event("Camp", 1, 3), event("Trip", 5)])).status, 204);
  assert.equal((await send(3, 7, [event("Party", 6)])).status, 204);
  assert.deepEqual(titles(await home.shown(wall)), ["Camp", "Party"], "a wall doesn't see what a parent hides");
  assert.deepEqual(titles(await home.shown()).sort(), [...school, "Camp", "Party"].sort());

  const hears = await wall.listen();
  await send(3, 7, [event("Party", 6)]);
  assert.deepEqual(await hears.heard(), [], "the same again is no news");
  await home.pass(3 * 60 * 60);
  await until(async () => (await home.source(id)).error === "house_silent");
  await until(async () => (await hears.heard()).some(({ topic }) => topic === "calendar"));
  assert.deepEqual((await home.shown(wall)).outdated.map(({ calendar }) => calendar.name), ["Family"]);
  await send(0, 7, []);
  assert.deepEqual(await home.shown(wall), { events: [], outdated: [] });
});
