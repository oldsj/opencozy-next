// What ends by itself, a parent's sign-in on a phone and the app on a device: who hears of it, when, and how often.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { APP_NAME } from "../local/name.mjs";
import * as apple from "../local/outside/apple.mjs";
import { start } from "../local/world.mjs";

const world = await start();
after(() => world.close());

const DAY = 86_400;
const address = () => randomBytes(32).toString("hex");
const SIGN_IN = "This phone’s sign-in ends soon";
const IPAD = `${APP_NAME} on a child’s iPad ends soon`;
const PHONE = `${APP_NAME} on this phone ends soon`;

async function family() {
  const adults = ["olive", "ash"].map((name) => [name, `${name}-${crypto.randomUUID()}@example.test`]);
  const home = await world.family({ name: "Maple House", adults, children: ["Robin"] });
  let gone = 0;
  /** That many days from the start. This machine's clock stays there, and only the family's goes on. */
  const at = (days) => new Date(Math.round(Date.now() / 1000 + days * DAY) * 1000).toISOString();
  const register = async (who, token, appEndsAt) => {
    const path = who.kind === "phone" ? "/phone/session/push" : "/device/push";
    const answer = await who.send("PUT", path, { token, environment: "production", appEndsAt });
    assert.equal(answer.status, 200, answer.text);
  };
  /** Nothing is left to do now. */
  const settled = async () => {
    const due = "SELECT json_quote(key) AS json FROM job WHERE kind IN ('send_push', 'ending_soon') AND due <= unixepoch() + (SELECT seconds FROM clock)";
    for (const end = Date.now() + 10_000; (await home.rows(due)).length > 0; await wait(20)) assert.ok(Date.now() < end, "it still has something to say");
  };
  /** Goes to that day, a minute later, and gives what this phone was told so far. */
  const day = async (days) => {
    await settled();
    const seconds = Math.round(days * DAY + 60 - gone);
    gone += seconds;
    await home.pass(seconds);
    await settled();
  };
  const told = (token) => apple.sent.filter(({ to }) => to === token).map(({ payload }) => [payload.aps.alert.title, /ends (.+?), and|opening (.+?)\./.exec(payload.aps.alert.body)?.slice(1).find(Boolean)]);
  return Object.assign(home, { at, register, day, told, settled, adult: await home.as("adult") });
}
const week = (title) => [title, "in a week"];
const last = (title) => [title, "within a day"];

test("a phone hears a week before its sign-in ends and on the last day, and nobody else does", async () => {
  const home = await family();
  const [olive, ash] = [await home.as("phone"), await home.as("phone", { adult: home.adults[1] })];
  const [one, other, away] = [address(), address(), address()];
  await home.register(olive, one);
  await home.register(ash, other);
  const { session } = (await olive.get("/phone/session")).body;
  const ends = (Date.parse(session.expiresAt) - Date.now()) / 1000 / DAY;
  assert.ok(ends > 8);
  await home.register(await home.as("phone"), away);
  await home.adult.send("DELETE", `/phones/${(await home.adult.get("/phones")).body.items.at(-1).id}`);

  await home.day(ends - 7.1);
  await home.register(olive, one); // as the app does whenever it starts
  assert.deepEqual(home.told(one), []);
  await home.day(ends - 7);
  await home.register(olive, one);
  await home.day(ends - 2);
  assert.deepEqual([home.told(one), home.told(other)], [[week(SIGN_IN)], [week(SIGN_IN)]]);

  // One parent signs in again on that phone, and only the other one is reminded.
  await home.register(await home.as("phone"), one);
  await home.day(ends - 1);
  await home.day(ends + 1);
  assert.deepEqual([home.told(one), home.told(other), home.told(away)], [[week(SIGN_IN)], [week(SIGN_IN), last(SIGN_IN)], []]);
  assert.ok(!/maple|robin|olive|ash/i.test(JSON.stringify(apple.sent.map(({ payload }) => payload))));
});

test("a mute holds it back only as long as there is time", async () => {
  const home = await family();
  const [short, long] = [await home.as("phone"), await home.as("phone", { adult: home.adults[1] })];
  const [one, other] = [address(), address()];
  await home.register(short, one, home.at(20));
  await home.register(long, other, home.at(20));
  const mute = async (phone, days) => assert.equal((await phone.send("PUT", "/push/mute", { until: home.at(days) })).status, 200);
  await mute(short, 15);
  await mute(long, 60);
  await home.day(13);
  await home.day(14.5);
  assert.deepEqual([home.told(one), home.told(other)], [[], []]);
  await home.day(15);
  assert.deepEqual([home.told(one), home.told(other)], [[[PHONE, "in a few days"]], []]);
  await home.day(19);
  await home.day(21);
  assert.deepEqual([home.told(one), home.told(other)], [[[PHONE, "in a few days"], last(PHONE)], [last(PHONE)]]);
});

test("all parents hear that the app on a child's iPad ends, until it is installed again", async () => {
  const home = await family();
  const phones = [address(), address()];
  const ipads = {};
  const tokens = {};
  const odd = { past: home.at(-3), far: "9999-01-01T00:00:00Z", unknown: undefined };
  for (const name of ["stays", "again", "removed", "paired", ...Object.keys(odd)]) {
    [ipads[name], tokens[name]] = [await home.as("device"), address()];
    await home.register(ipads[name], tokens[name], name in odd ? odd[name] : home.at(40));
  }
  await home.register(await home.as("phone"), phones[0]);
  const shown = async () => {
    const { devices } = (await (await home.as("adult")).get("/devices")).body; // a browser's session is over after 30 days
    return Object.keys(ipads).filter((name) => devices.find(({ id }) => id === ipads[name].id)?.appEndsAt);
  };
  assert.deepEqual(await shown(), []);
  await home.day(12);
  assert.deepEqual(await shown(), ["stays", "again", "removed", "paired"]);

  assert.equal((await home.adult.send("DELETE", `/devices/${ipads.removed.id}`)).status, 204);
  await home.register(await home.as("device"), tokens.paired, home.at(75)); // the same iPad, paired anew
  await home.day(33);
  const ofIpads = (token) => home.told(token).filter(([title]) => title === IPAD);
  assert.deepEqual(ofIpads(phones[0]), [week(IPAD), week(IPAD)], "`stays` and `again`");
  await home.register(ipads.again, tokens.again, home.at(80));
  assert.deepEqual(await shown(), ["stays"]);

  // The other parent gets a phone only now, and hears what is still true.
  await home.register(await home.as("phone", { adult: home.adults[1] }), phones[1]);
  await home.settled();
  assert.deepEqual(ofIpads(phones[1]), [[IPAD, "in a week"]]);
  await home.day(39);
  await home.day(41);
  assert.deepEqual(ofIpads(phones[0]), [week(IPAD), week(IPAD), last(IPAD)]);
  assert.deepEqual(ofIpads(phones[1]), [week(IPAD), last(IPAD)]);
  assert.deepEqual(await shown(), ["stays"], "it has ended, which parents still see");
});

test("a phone that Apple didn't know hears it when it registers again", async () => {
  const home = await family();
  const phone = await home.as("phone");
  const [before, now] = [address(), address()];
  await home.register(phone, before, home.at(10));
  apple.instead.set(before, [410, "Unregistered"]);
  await home.day(4);
  await home.register(phone, now, home.at(10));
  await home.settled();
  assert.deepEqual(home.told(now), [[PHONE, "in a week"]]);
});
