// Google accounts: only the browser that went to Google can come back, once and soon. The token that stays
// here is never seen again, only the parent who connected an account sees what is in it, and it is over when a
// parent or Google says so.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import * as apple from "../local/outside/apple.mjs";
import { day } from "../local/outside/calendar.mjs";
import * as google from "../local/outside/google.mjs";
import { connect } from "../local/things/google.mjs";
import { start } from "../local/world.mjs";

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
/** What the calendars screen hears. */
const outcome = ({ status, headers }) => {
  assert.equal(status, 303);
  const [path, query] = headers.get("location").split("?");
  assert.equal(path, "/calendars");
  return Object.fromEntries(new URLSearchParams(query));
};
const tokenOf = (email) => [...google.allowed].filter(([, of]) => of === email).map(([token]) => token);

let families = 0;
async function family() {
  const n = families++;
  const home = await world.family({ name: "Maple House", adults: [["Olive", `olive${n}@example.test`], ["Ash", `ash${n}@example.test`]], children: ["Robin"] });
  const adult = await home.as("adult");
  const accounts = async () => (await adult.get("/calendar/google/connections")).body.connections;
  const followed = async () => (await adult.get("/calendars")).body.calendars;
  const follow = (connection, googleId, who = adult) =>
    who.post(`/calendar/google/connections/${connection}/calendars`, { googleId, name: "Olive", color: "sky", showOnDisplay: true });
  const disconnect = ({ id, version }) => adult.send("DELETE", `/calendar/google/connections/${id}?expectedVersion=${version}`);
  const jobs = (kind) => home.rows(`SELECT json_quote(key) AS json FROM job WHERE kind = '${kind}'`);
  return Object.assign(home, { adult, email: `google${n}@example.test`, accounts, followed, follow, disconnect, jobs });
}

test("only the browser that went to Google comes back, once and within ten minutes", async () => {
  const home = await family();
  const { adult, email } = home;
  const go = async (who = adult, said) => {
    const { body, text } = await who.send("POST", "/calendar/google/connect");
    assert.ok(body.authorizeUrl, text);
    const { search } = google.consent(body.authorizeUrl, email, said);
    return `/calendar/google/callback${search}`;
  };
  const way = await go();
  const stranger = await (await family()).as("adult");
  for (const other of [await home.as("adult"), await home.as("adult", { adult: home.adults[1] }), stranger]) {
    assert.deepEqual(outcome(await other.get(way)), { google: "expired" }, "somebody else's way back");
  }
  assert.equal((await world.send("GET", `/api${way}`)).status, 401);
  assert.deepEqual(await home.accounts(), []);
  const [one, two] = (await Promise.all([adult.get(way), adult.get(way)])).map(outcome);
  assert.deepEqual([one.google, two.google].sort(), ["connected", "expired"]);
  assert.deepEqual(outcome(await adult.get(way)), { google: "expired" }, "once");

  const late = await go();
  const before = await go();
  assert.deepEqual(outcome(await adult.get(late)), { google: "expired" }, "a newer one takes its place");
  await home.pass(10 * 60);
  assert.deepEqual(outcome(await adult.get(before)), { google: "expired" });
  assert.deepEqual(outcome(await adult.get(await go(adult, { error: "access_denied" }))), { google: "denied" });
  assert.deepEqual(outcome(await adult.get(await go(adult, { scope: "openid email" }))), { google: "scope_missing" });
  assert.equal((await home.accounts()).length, 1);
});

test("a calendar shows its times, without what is private or not agreed to, and nobody ever sees the token", async () => {
  const home = await family();
  const { adult, email } = home;
  const at = (days, time) => ({ dateTime: `${day(days)}T${time}Z` });
  const secrets = { location: "The secret place", description: "The secret plan", attendees: [{ email: "guest@example.test" }] };
  google.account(email, [
    { id: "lesson_1", recurringEventId: "lesson", originalStartTime: at(1, "20:00:00"), summary: "Piano", start: at(1, "21:00:00"), end: at(1, "22:00:00"), ...secrets },
    { id: "lesson_2", recurringEventId: "lesson", originalStartTime: at(2, "20:00:00"), summary: "Piano", start: at(2, "20:00:00"), end: at(2, "21:00:00") },
    { id: "doctor", summary: "The secret doctor", visibility: "private", start: at(3, "15:00:00"), end: at(3, "16:00:00") },
    { id: "trip", summary: "A trip", status: "tentative", start: { date: day(4) }, end: { date: day(6) } },
    ...["accepted", "tentative", "needsAction", "declined"].map((responseStatus) => ({ id: responseStatus.toLowerCase(), summary: responseStatus, start: at(6, "15:00:00"), end: at(6, "16:00:00"), attendees: [{ email: "guest@example.test", responseStatus: "accepted" }, { email, self: true, responseStatus }] })),
    { id: "gone", summary: "Canceled", status: "cancelled", start: at(4, "15:00:00"), end: at(4, "16:00:00") },
    { id: "odd", summary: "Without a time" },
  ]);
  const { connection } = outcome(await connect(adult, email));
  const list = `/calendar/google/connections/${connection}/calendars`;
  assert.deepEqual((await adult.get(list)).body.calendars.map(({ name, primary }) => [name, primary]), [[email, true], ["Family", false]]);
  const added = await home.follow(connection, email);
  assert.equal(added.status, 201, added.text);
  assert.equal(added.body.googleConnectionId, connection);
  assert.equal(code(await home.follow(connection, email)), "calendar_exists");
  assert.equal((await adult.get(list)).body.calendars[0].calendarId, added.body.id);
  await until(async () => (await home.followed())[0].lastSyncAt);

  const wall = await home.as("display", { scopes: ["today", "calendar"] });
  const { events } = (await wall.get(`/calendar?from=${day()}&to=${day(8)}`)).body;
  assert.deepEqual(events.map(({ title, allDay, status }) => [title, allDay, status]), [
    ["Piano", false, "confirmed"],
    ["Piano", false, "confirmed"],
    [undefined, false, "confirmed"],
    ["A trip", true, "tentative"],
    ["accepted", false, "confirmed"],
    ["tentative", false, "confirmed"],
  ]);
  assert.equal(events[0].seriesId, events[1].seriesId);
  assert.deepEqual([events[3].start, events[3].end], [day(4), day(6)]);

  const [token] = tokenOf(email);
  const stored = JSON.stringify([await home.everything(), await home.rows("SELECT json_array(kind, key) AS json FROM job"), await home.rows("SELECT json_array(answer) AS json FROM command")]);
  const { status: exported, body: everything } = await adult.get("/household/export");
  assert.deepEqual([exported, everything.googleAccounts.map((one) => one.email)], [200, [email]]);
  const said = JSON.stringify([await home.accounts(), await home.followed(), events, everything]);
  const log = world.log().join("\n");
  for (const text of [stored, said, log]) {
    assert.ok(!text.includes(token) && !text.includes("ya29.") && !text.includes("secret"), "a secret got out");
  }
  assert.ok(!log.includes("Piano") && !log.includes(email));
});

test("when Google says no, parents hear it once and nothing asks again until they connect it", async () => {
  const home = await family();
  const { adult, email } = home;
  const phone = randomBytes(32).toString("hex");
  assert.equal((await (await home.as("phone")).send("PUT", "/phone/session/push", { token: phone, environment: "production" })).status, 200);
  const { connection } = outcome(await connect(adult, email));
  await home.follow(connection, email);
  await home.follow(connection, "maple@group.calendar.example.test");
  await until(async () => (await home.followed()).every(({ lastSyncAt }) => lastSyncAt));

  google.now.away = true;
  await home.pass(30 * 60);
  await until(async () => (await home.followed()).every(({ error }) => error === "timeout"));
  google.now.away = false;
  assert.equal((await home.accounts())[0].needsReconnect, false, "that Google is away means nothing");

  for (const token of tokenOf(email)) google.allowed.delete(token);
  await home.pass(6 * 60 * 60);
  await until(async () => (await home.jobs("fetch_calendar")).length === 0);
  assert.deepEqual((await home.followed()).map(({ status, error }) => [status, error]), Array(2).fill(["needs_reauth", "token_expired"]));
  assert.equal((await home.accounts())[0].needsReconnect, true);
  assert.equal(code(await adult.get(`/calendar/google/connections/${connection}/calendars`)), "reconnect_needed");
  assert.equal(code(await home.follow(connection, "another")), "reconnect_needed");
  await until(async () => (await home.jobs("send_push")).length === 0);
  const before = google.asked.length;
  await home.pass(24 * 60 * 60);
  await until(async () => (await home.jobs("send_push")).length === 0);
  assert.equal(google.asked.length, before, "it asked again");
  assert.deepEqual((await apple.to(phone)).map(({ payload }) => payload.aps.alert.title), ["Google wants you to sign in again"]);

  assert.deepEqual(outcome(await connect(adult, email)), { google: "connected", connection });
  await until(async () => (await home.followed()).every(({ status }) => status === "ok"));
});

test("a parent who disconnects takes the permission back, also when Google hears it late", async () => {
  const home = await family();
  const { adult, email } = home;
  const { connection } = outcome(await connect(adult, email));
  await home.follow(connection, email);
  const [account] = await home.accounts();
  assert.equal(account.calendars, 1);
  assert.equal((await home.disconnect({ ...account, version: 9 })).status, 409);
  google.now.away = true;
  assert.equal((await home.disconnect(account)).status, 204);
  assert.deepEqual([await home.accounts(), await home.followed()], [[], []]);
  assert.equal(tokenOf(email).length, 1);
  google.now.away = false;
  await home.pass(60 * 60);
  await until(() => tokenOf(email).length === 0);
  await until(async () => (await home.rows("SELECT '1' AS json FROM google_leave")).length === 0);

  // The eleventh account isn't kept, neither here nor at Google.
  for (let n = 0; n < 10; n += 1) assert.equal(outcome(await connect(adult, `${n}.${email}`)).google, "connected");
  assert.deepEqual(outcome(await connect(adult, email)), { google: "too_many" });
  await until(() => tokenOf(email).length === 0);
  assert.equal((await home.accounts()).length, 10);
  assert.equal(outcome(await connect(adult, `3.${email}`)).google, "connected", "one that is already there");
});

test("only the parent who connected an account sees its calendars, and the other one what was picked", async () => {
  const home = await family();
  const { adult, email } = home;
  const ash = await home.as("adult", { adult: home.adults[1] });
  const { connection } = outcome(await connect(ash, email));
  assert.equal((await home.follow(connection, "maple@group.calendar.example.test", ash)).status, 201);
  for (const refused of [await adult.get(`/calendar/google/connections/${connection}/calendars`), await home.follow(connection, email)]) {
    assert.deepEqual([refused.status, code(refused)], [403, "not_yours"]);
  }
  const [{ id, version, name, color }] = await home.followed();
  const hidden = await adult.send("PATCH", `/calendars/${id}`, { name, color, showOnDisplay: false, expectedVersion: version });
  assert.equal(hidden.status, 200, hidden.text);
  assert.equal((await adult.send("DELETE", `/calendars/${id}?expectedVersion=${hidden.body.version}`)).status, 204);
});

test("a parent who is removed takes along what they connected, unless another parent has taken it over", async () => {
  const home = await family();
  const { adult, email } = home;
  const [, ashId] = home.adults;
  const ash = await home.as("adult", { adult: ashId });
  const taken = `taken.${email}`;
  for (const one of [email, taken]) {
    const { connection } = outcome(await connect(ash, one));
    assert.equal((await home.follow(connection, one, ash)).status, 201);
  }
  assert.equal(outcome(await connect(adult, taken)).google, "connected");
  assert.equal((await adult.send("DELETE", `/adults/${ashId}`)).status, 204);
  assert.deepEqual((await home.accounts()).map((one) => one.email), [taken]);
  assert.equal((await home.followed()).length, 1);
  await until(() => tokenOf(email).length === 0);
  assert.ok(tokenOf(taken).length > 0, "this one is somebody else's now");
});
