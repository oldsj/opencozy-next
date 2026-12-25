// Live updates: who hears what, and when they end.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { SITE, caller, start } from "../local/world.mjs";

const world = await start();
after(() => world.close());
const family = (name) => world.family({ name, adults: [["Olive", `${crypto.randomUUID()}@example.test`]], children: ["Robin"] });

test("everybody hears about what they may fetch, and never what it is", async () => {
  const [home, other] = [await family("Maple House"), await family("Harbor House")];
  const adult = await home.as("adult");
  const wall = await (await home.as("display", { scopes: ["today"] })).listen();
  const phone = await (await home.as("phone")).listen();
  const stranger = await (await other.as("adult")).listen();
  const [childId] = home.children;

  await adult.made("/chores", { childId, title: "Feed the fish", points: 2 });
  await home.as("phone"); // a new credential
  await adult.made("/children", { name: "Wren" });
  const [today, credentials, children] = [{ topic: "today", childId }, { topic: "credentials" }, { topic: "children" }];
  assert.deepEqual(await phone.heard(), [today, credentials, children]);
  assert.deepEqual(await wall.heard(), [today, children], "credentials are for parents");
  assert.deepEqual(await stranger.heard(), []);
  // A refused change is no news.
  await adult.post("/chores", { childId: crypto.randomUUID(), title: "x", points: 1 });
  assert.deepEqual(await phone.heard(), []);
});

test("a socket ends with its credential, and nobody else's does", async () => {
  const home = await family("Maple House");
  const adult = await home.as("adult");
  const [kitchen, hall] = [await home.as("display", { scopes: ["today"] }), await home.as("display", { scopes: ["today"] })];
  const [gone, stays] = [await kitchen.listen(), await hall.listen()];
  assert.equal((await adult.send("DELETE", `/displays/${kitchen.id}`)).status, 204);
  assert.equal(await gone.end(), 1008);
  await assert.rejects(kitchen.listen(), /401/);
  await stays.heard();
  // Also one of a page that goes along with the phone that opened it.
  const phone = await home.as("phone");
  const secret = /=([^;]+)/.exec((await phone.post("/phone/web-session")).headers.get("Set-Cookie"))[1];
  const web = await caller(world, { kind: "adult", secret }).listen();
  assert.equal((await adult.send("DELETE", `/phones/${phone.id}`)).status, 204);
  assert.equal(await web.end(), 1008);

  // One whose time is over hears nothing more, though nobody removed it.
  const session = await adult.listen();
  await home.pass(31 * 24 * 60 * 60);
  await (await home.as("adult")).made("/children", { name: "Wren" });
  assert.equal(await session.end(), 1008);
  assert.ok(!session.said.some(({ topic }) => topic === "children"));
  assert.ok((await stays.heard()).some(({ topic }) => topic === "children"));
});

test("a cookie opens live updates only for our own page, and whoever listens may not talk", async () => {
  const home = await family("Maple House");
  const wall = await home.as("display", { scopes: ["today"] });
  const cookie = { Cookie: `__Host-display=${wall.secret}` };
  for (const Origin of ["https://another.example", "null", `${SITE}.another.example`]) await assert.rejects(world.listen({ ...cookie, Origin }), /403/, Origin);
  await assert.rejects(world.listen(cookie), /403/);
  await assert.rejects(world.listen({ Origin: SITE }), /401/);
  await assert.rejects((await home.as("service", { scopes: ["today:read"] })).listen(), /403/);

  const socket = await wall.listen();
  socket.send("tell me more");
  assert.equal(await socket.end(), 1008);
  // A screen that comes back again and again doesn't pile up sockets.
  const many = [];
  for (let n = 0; n < 21; n++) many.push(await wall.listen());
  await many.at(-1).heard();
  assert.equal(await Promise.any(many.map((one) => one.end())), 1008);
  assert.equal(many.filter(({ closed }) => closed).length, 1);
});
