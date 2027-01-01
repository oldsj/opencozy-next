// TVs: off unless somebody may watch now, and a child's time is used once, for what they watched.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { request } from "node:http";
import { connect, createServer } from "node:net";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { house } from "../local/house.mjs";
import { APP_NAME } from "../local/name.mjs";
import * as apple from "../local/outside/apple.mjs";
import { anHour } from "../local/things/tvs.mjs";
import { SITE, start } from "../local/world.mjs";

const world = await start();
after(() => world.close());

const HOUR = 3600;
let families = 0;
/** Two TVs, and a first child with an hour of TV time. */
async function family() {
  const home = await world.family({ name: "Maple House", adults: [["Olive", `tvs${families++}@example.test`]], children: ["Robin", "Wren"] });
  const parent = await home.as("adult");
  const [robin, wren] = home.children;
  const den = await parent.made("/tvs", { name: "Den TV" });
  const playroom = await parent.made("/tvs", { name: "Playroom TV" });
  const [at, credit] = await Promise.all([house(home), anHour(parent, robin)]);
  /** So many seconds go by, and the house keeps asking. */
  const pass = async (seconds) => {
    for (let left = seconds; left > 0; left -= 240) {
      await home.pass(Math.min(left, 240));
      await at.online();
    }
  };
  const watch = (tv, childId, more) => parent.post(`/tvs/${tv.id}/session`, childId ? { watcher: "child", childId } : { watcher: "parents" }, more);
  const time = async (child = robin) => (await parent.get(`/children/${child}/tv`)).body;
  const history = async () => (await parent.get("/tvs/history")).body;
  const question = async (tv) => (await parent.get("/inbox")).body.tvs.tvs.find((one) => one.id === tv.id)?.prompt;
  const answer = ({ id }, body) => parent.post(`/tv-prompts/${id}/answer`, { expectedVersion: 1, ...body });
  return { home, parent, robin, wren, den, playroom, credit, at, pass, watch, time, history, question, answer };
}
/** A line of the network between the house and the server, which can be cut. */
async function aLine() {
  const line = createServer((near) => {
    const far = connect(world.url.port, world.url.hostname);
    near.on("error", () => far.destroy()).pipe(far.on("error", () => near.destroy())).pipe(near);
  });
  const mend = (port = 0) => new Promise((done) => line.listen(port, "127.0.0.1", done));
  await mend();
  const { port } = line.address();
  const ask = ({ secret }) =>
    new Promise((resolve, reject) => {
      const headers = { host: new URL(SITE).host, authorization: `Bearer ${secret}` };
      const asked = request({ host: "127.0.0.1", port, path: "/api/tv/allowances", headers, agent: false }, async (answer) => {
        resolve({ status: answer.statusCode, body: JSON.parse((await answer.toArray()).join("")) });
      });
      asked.on("error", reject).end();
    });
  return { ask, cut: () => new Promise((done) => line.close(done)), mend: () => mend(port) };
}
/** Where a parent's phone gets its notifications. */
async function aPhone(home) {
  const token = randomBytes(32).toString("hex");
  await (await home.as("phone")).send("PUT", "/phone/session/push", { token, environment: "production" });
  return token;
}
const refused = (answer, status, code) => assert.deepEqual([answer.status, answer.body.error?.code], [status, code], answer.text);
/** The clock runs on while a test does something. */
const about = (seconds, expected) => assert.ok(Math.abs(seconds - expected) <= 5, `${seconds} instead of about ${expected}`);

test("a TV is off until somebody may watch, and off again when they may not", async () => {
  const { home, parent, robin, wren, den, playroom, at, pass, watch, time, history, question, answer } = await family();
  assert.deepEqual([den.key, playroom.key], ["tv-1", "tv-2"]);
  assert.deepEqual(await at.online(), {});
  assert.deepEqual(await at.power("tv-1", "playing"), { tvId: den.id, power: "on", online: false, asking: true });
  const asked = await question(den);
  refused(await answer(asked, { answer: "child", childId: wren }), 409, "no_tv_time");
  refused(await answer(asked, { answer: "child" }), 422, "invalid_answer");
  assert.deepEqual(await at.online(), {});

  // On their own iPad a child can say yes to a TV that asks, and stop only what they watch.
  const [robins, wrens] = await Promise.all([robin, wren].map((child) => home.as("device", { children: [child] })));
  refused(await robins.post(`/children/${robin}/tv/watch`, { tvId: playroom.id }), 409, "not_asking");
  assert.equal((await robins.post(`/children/${robin}/tv/watch`, { tvId: den.id })).status, 200);
  assert.deepEqual(await at.online(), { "tv-1": 300 });
  refused(await answer(asked, { answer: "parents" }), 409, "already_answered");
  refused(await watch(playroom, robin), 409, "already_watching");
  refused(await wrens.post(`/tvs/${den.id}/done`), 403, "not_your_session");

  // The house cuts it off a minute early, because what is loaded plays on. Then the hour is used, once.
  await pass(HOUR - 100);
  assert.ok((await at.online())["tv-1"] < 60);
  await pass(60);
  assert.deepEqual(await at.online(), {});
  await pass(60);
  assert.equal((await time()).secondsRemaining, 0);
  const [over] = (await history()).sessions;
  assert.deepEqual([over.endReason, over.watchedSeconds, over.childName], ["time_up", HOUR, "Robin"]);

  // Parents aren't charged. A TV that is turned off is off for the house too.
  assert.equal((await watch(den)).body.watcher, "parents");
  assert.deepEqual(await at.online(), { "tv-1": 300 });
  await at.power("tv-1", "off");
  assert.deepEqual(await at.online(), {});

  // Opened by a parent, for everybody, until it closes. Nobody else ever gets a removed TV's key.
  assert.equal((await parent.post("/tvs/open", { all: true, duration: "1h" })).status, 200);
  assert.deepEqual(await at.online(), { "tv-1": 300, "tv-2": 300 });
  await parent.post("/tvs/close", { tvIds: [den.id] });
  assert.deepEqual(await at.online(), { "tv-2": 300 });
  assert.equal((await parent.send("DELETE", `/tvs/${playroom.id}`)).status, 204);
  assert.deepEqual(await at.online(), {});
  assert.equal((await parent.made("/tvs", { name: "Attic TV" })).key, "tv-3");
});

test("while the house is silent no time starts, and what runs ends with the rest banked once", async () => {
  const { home, robin, den, at, pass, watch, time, history } = await family();
  refused(await watch(den, robin), 409, "house_silent");
  await at.online();
  await home.pass(70);
  refused(await watch(den, robin), 409, "house_silent");
  about((await time()).secondsRemaining, HOUR);
  await at.online();
  assert.equal((await watch(den, robin, { key: "one-tap" })).status, 200);
  await pass(600);

  // Most questions write nothing, and yet what is stored is never old.
  const noted = async () => (await home.rows("SELECT CAST(asked AS TEXT) AS json FROM house"))[0];
  const before = await noted();
  await home.pass(3);
  await at.online();
  assert.equal(await noted(), before);
  await home.pass(10);
  await at.online();
  assert.ok((await noted()) >= before + 13);

  // Then nothing for two hours. The last answer let the TV run for five minutes.
  await home.pass(2 * HOUR);
  about((await time()).secondsRemaining, HOUR - 613 - 300);
  assert.deepEqual(await at.online(), {});
  const [over, ...others] = (await history()).sessions;
  assert.deepEqual([over.endReason, others], ["house_silent", []]);
  about(over.watchedSeconds, 913);
  assert.equal((await time()).secondsRemaining, HOUR - over.watchedSeconds);
  await watch(den, robin, { key: "one-tap" }); // sent again, it starts nothing
  assert.deepEqual(await at.online(), {});
});

test("time given or taken back while a TV runs counts what was watched first", async () => {
  const { home, parent, robin, den, credit, at, pass, watch, time, history } = await family();
  await at.online();
  await watch(den, robin);
  await pass(900);
  const more = await anHour(parent, robin);
  about((await time()).watching.secondsRemaining, 2 * HOUR - 900);
  const cancel = async (id) => (await parent.post(`/redemptions/${id}/cancel`, { expectedVersion: 1 })).body;
  refused(await parent.post(`/children/${robin}/tv/credits/${more}/forfeit`), 409, "cancel_the_reward");

  assert.equal((await cancel(more)).refundedPoints, 6, "none of it was watched");
  about((await time()).watching.secondsRemaining, HOUR - 900);
  assert.deepEqual(await at.online(), { "tv-1": 300 });

  // A parent's gift, and the end of it.
  const grant = (body) => parent.post(`/children/${robin}/screen-time/grant`, { minutes: 30, target: "tv", ...body });
  refused(await grant({ startNow: true }), 422, "start_now_tv");
  const { tv, spend } = (await grant({ startNow: false })).body;
  about(tv.watching.secondsRemaining, HOUR - 900 + 1800);
  assert.deepEqual([spend, tv.credits.at(-1).grantedBy], [undefined, "Olive"]);
  const taken = await parent.post(`/children/${robin}/tv/credits/${tv.credits.at(-1).id}/forfeit`);
  assert.equal(taken.body.forfeitedSeconds, 1800);
  about(taken.body.tv.watching.secondsRemaining, HOUR - 900);
  await pass(930);
  const stored = () => home.rows("SELECT json_object('id', id, 'used', used) AS json FROM credit ORDER BY id");
  const before = await stored();
  const shown = (await parent.get("/redemptions")).body.redemptions.find(({ id }) => id === credit);
  assert.equal(shown.usedMinutes, 31, "what runs now counts, before anything stores it");
  assert.deepEqual(await stored(), before);
  const half = await cancel(credit);
  assert.deepEqual([half.refundedPoints, half.usedMinutes], [2, 31], "a little more than half was watched");
  assert.deepEqual(await at.online(), {}, "nothing is left to watch with");
  assert.deepEqual([(await time()).secondsRemaining, (await history()).sessions[0].endReason], [0, "time_up"]);

  // A child who is archived leaves the TV, and pays for what they watched.
  await anHour(parent, robin);
  await watch(den, robin);
  await pass(600);
  assert.equal((await parent.send("PATCH", `/children/${robin}`, { name: "Robin", archived: true, expectedVersion: 1 })).status, 200);
  assert.deepEqual(await at.online(), {});
  about((await home.rows("SELECT CAST(sum(seconds - used) AS TEXT) AS json FROM credit WHERE closed = 0"))[0], HOUR - 600);
});

test("an off that arrives late doesn't end a new session, and a real one does", async () => {
  const { robin, den, playroom, at, pass, watch, history } = await family();
  // The house's clock is an hour ahead for once. What it says later still counts.
  await at.power("tv-1", "playing", -HOUR);
  await watch(den, robin);
  await pass(900);
  const late = await at.power("tv-1", "off", 1200);
  assert.deepEqual([late.power, late.online], ["on", true], "it was turned on since");
  assert.equal((await at.power("tv-1", "off", 0)).online, false);
  assert.equal((await history()).sessions[0].endReason, "tv_off");

  // Nothing is known of this TV. If it is still off after a while, nobody is watching.
  assert.equal((await watch(playroom, robin)).status, 200);
  assert.equal((await at.power("tv-2", "off", 600)).online, true);
  await pass(660);
  assert.equal((await at.power("tv-2", "off", 1260)).online, false);
});

test("a TV that keeps trying asks the parents, and leaves them alone after a no", async () => {
  const { home, den, at, question, answer } = await family();
  const phone = await aPhone(home);
  const tries = [];
  for (const wait of [0, 60, 60, 61, 60]) {
    await home.pass(wait);
    tries.push(await at.tries("tv-1"));
  }
  assert.deepEqual(tries, ["suppressed", "suppressed", "suppressed", "requested", "pending"]);
  assert.equal(await at.tries("tv-9"), "unknown");
  const asked = await question(den);
  assert.equal((await answer(asked, { answer: "not_now" })).body.prompt.state, "dismissed");
  const told = (await apple.to(phone, 2)).map(({ payload }) => payload.opencozy);
  assert.deepEqual(told, [{ type: "approval.pending", itemId: asked.id, kind: "tv", version: 1, pendingCount: 1 }, { type: "approval.resolved", itemId: asked.id, pendingCount: 0 }]);
  assert.equal(await at.tries("tv-1"), "suppressed");
  await home.pass(5);
  assert.equal((await at.power("tv-1", "playing")).asking, true, "somebody has just turned it on");
  assert.equal(await at.tries("tv-1"), "pending");
  assert.deepEqual(await at.online(), {});
});

test("a cut line is noticed at both ends, and each tells the parents by itself", async () => {
  const { home, parent } = await family();
  const phone = await aPhone(home);
  const line = await aLine();
  const told = [];
  let now = 0;
  const at = await house(home, { ask: line.ask, tell: (news) => told.push(news), clock: () => now });
  /** So many seconds go by at both ends, and the house asks. */
  const later = async (seconds) => {
    now += seconds;
    await home.pass(seconds);
    return at.online().then(() => "answered", ({ message }) => message);
  };
  const pushed = async (count) => (await apple.to(phone, count)).map(({ payload }) => payload.aps.alert.title);
  assert.equal(await later(240), "answered");

  await line.cut();
  assert.equal(await later(240), "no answer: ECONNREFUSED");
  assert.deepEqual(told, [], "it may be short");
  await later(70);
  await later(HOUR);
  assert.deepEqual(told, [`${APP_NAME} doesn't answer your home`]);
  assert.deepEqual(await pushed(1), [`Your home has lost touch with ${APP_NAME}`]);

  await line.mend();
  assert.equal(await later(5), "answered");
  assert.deepEqual(told.splice(0), [`${APP_NAME} doesn't answer your home`, `${APP_NAME} answers your home again`]);
  assert.deepEqual(await pushed(2), [`Your home has lost touch with ${APP_NAME}`, "Your home is back in touch"]);

  // The line is fine, and the house has a key that nobody takes any more.
  for (const { id } of (await parent.get("/credentials")).body.items) await parent.send("DELETE", `/credentials/${id}`);
  assert.equal(await later(240), "no answer: 401");
  await later(70);
  assert.deepEqual(told, [`${APP_NAME} doesn't answer your home`]);
  await line.cut();
});

test("parents hear once that the house is silent, and once that it is back", async () => {
  const { home, parent, at, pass } = await family();
  const phone = await aPhone(home);
  await at.online();
  await pass(600);
  await home.pass(310);
  const told = async (count) => (await apple.to(phone, count)).map(({ payload }) => payload.aps.alert.title);
  assert.deepEqual(await told(1), [`Your home has lost touch with ${APP_NAME}`]);
  await home.pass(HOUR);
  await pass(60);
  assert.deepEqual(await told(2), [`Your home has lost touch with ${APP_NAME}`, "Your home is back in touch"]);

  // Whoever removes the router's key knows that it is silent.
  for (const { id } of (await parent.get("/credentials")).body.items) await parent.send("DELETE", `/credentials/${id}`);
  await home.pass(310);
  const waiting = () => home.rows("SELECT json_quote(kind) AS json FROM job WHERE kind IN ('watch_house', 'send_push')");
  for (const end = Date.now() + 10_000; (await waiting()).length > 0; await wait(20)) assert.ok(Date.now() < end, "it still watches");
  assert.equal((await told(2)).length, 2);
});
