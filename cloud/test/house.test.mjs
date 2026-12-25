// The house: its keys, and which TVs it may turn on.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { caller, start } from "../local/world.mjs";

const world = await start();
after(() => world.close());

const refused = (answer, status, code) => assert.deepEqual([answer.status, answer.body.error?.code], [status, code], answer.text);

test("a key for the house does one thing, is shown once, and ends when a parent removes it", async () => {
  const [home, other] = await Promise.all(["Maple House", "Harbor House"].map((name) => world.family({ name, adults: [["Olive", `${name.slice(0, 5)}@example.test`]], children: ["Robin"] })));
  const parent = await home.as("adult");
  const wanted = { kind: "service", name: "Router", scopes: ["tv:gate"], allChildren: true };
  for (const [wrong, code] of [
    [{ scopes: ["tv:gate", "tv:report"] }, "one_permission"],
    [{ scopes: ["tv:control"] }, "unknown_scope"], // only an assistant acts for a parent
    [{ kind: "assistant" }, "unknown_scope"],
    [{ allChildren: false, childIds: other.children }, "invalid_children"],
  ]) {
    refused(await parent.post("/credentials", { ...wanted, ...wrong }), 400, code);
  }
  const { status, body } = await parent.post("/credentials", wanted, { key: "once" });
  assert.equal(status, 201);
  refused(await parent.post("/credentials", wanted, { key: "once" }), 409, "already_done");
  assert.ok(!JSON.stringify([await home.everything(), await home.rows("SELECT json_object('answer', answer) AS json FROM command")]).includes(body.secret), "it is stored somewhere");

  const router = caller(world, { kind: "service", secret: body.secret });
  const { madeBy, ...itself } = body.credential;
  assert.equal(madeBy.id, home.adults[0]);
  assert.deepEqual((await router.get("/credential")).body, itself, "without a parent's name");
  assert.deepEqual((await parent.get("/credentials")).body.items, [body.credential]);
  refused(await router.get("/children"), 403, "forbidden");
  refused(await parent.send("DELETE", `/credentials/${home.adults[0]}`), 404, "not_found");
  assert.equal((await parent.send("DELETE", `/credentials/${body.credential.id}`)).status, 204);
  refused(await router.get("/credential"), 401, "unauthorized");
});

test("blocked websites are tidied, never on both lists, and the house can read them", async () => {
  const home = await world.family({ name: "Maple House", adults: [["Olive", "sites@example.test"]], children: ["Robin"] });
  const [parent, router] = [await home.as("adult"), await home.as("service", { scopes: ["games:gate"] })];
  const save = (gamePortals, games) => parent.send("PUT", "/household/web-filter", { gamePortals, games });
  const saved = { gamePortals: ["a.example.test", "games.example.test"], games: ["blocks.example.test"] };
  assert.deepEqual((await save([" Games.Example.test. ", "a.example.test", "games.example.test", ""], ["blocks.example.test"])).body, saved);
  for (const wrong of ["example", "https://example.test", "a..test", "-a.test", "a_b.test", `${"a".repeat(64)}.test`]) {
    refused(await save([], [wrong]), 422, "invalid_domain");
  }
  refused(await save(["blocks.example.test"], ["BLOCKS.example.test"]), 422, "on_both_lists");
  assert.deepEqual((await router.get("/household/web-filter")).body, saved, "a refused list changes nothing");
  const [robin] = home.children;
  const ipad = await home.as("device", { children: [robin] });
  assert.deepEqual((await ipad.get(`/children/${robin}/screen-time`)).body.webFilter, saved);
});

test("the house lets a child's games through only while their iPad time runs", async () => {
  const home = await world.family({ name: "Maple House", adults: [["Olive", "games@example.test"]], children: ["Robin", "Wren"] });
  const [robin, wren] = home.children;
  const parent = await home.as("adult");
  const [all, onlyWren] = await Promise.all([undefined, [wren]].map((children) => home.as("service", { scopes: ["games:gate"], children })));
  const through = async (router) => (await router.get("/games/allowances")).body.allowances;
  const time = (what, body) => parent.post(`/children/${robin}/screen-time/${what}`, body);
  await time("grant", { minutes: 30, startNow: false });
  assert.deepEqual(await through(all), [], "it is only banked");
  await time("spend", { minutes: 10 });
  assert.deepEqual(await through(all), [{ childId: robin, secondsRemaining: 300 }]);
  assert.deepEqual(await through(onlyWren), []);
  await home.pass(500);
  assert.ok((await through(all))[0].secondsRemaining <= 100);
  await time("end", { scope: "now", refund: false });
  assert.deepEqual(await through(all), []);
});
