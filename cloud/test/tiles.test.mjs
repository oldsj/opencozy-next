// Home tiles: what the house may send, and what becomes of it.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { start } from "../local/world.mjs";

const world = await start();
after(() => world.close());

test("the house changes only what a parent allowed, and an old report never overwrites a newer one", async () => {
  const home = await world.family({ name: "Maple House", adults: [["Olive", "olive@example.test"]], children: ["Robin"] });
  const adult = await home.as("adult");
  const house = await home.as("service", { scopes: ["home:report"] });
  const wall = await (await home.as("display", { scopes: ["today", "home"] })).listen();
  const allow = (key, kind) => adult.made("/home/tiles", { key, label: key, kind });
  await allow("kitchen", "fahrenheit");
  await allow("bath", "humidity");
  const door = await allow("door", "door");
  const report = (values, more) => house.post("/house/tiles", { values: Object.entries(values).map(([key, value]) => ({ key, value })) }, more);
  const values = async () => (await adult.get("/home/tiles")).body.tiles.map(({ value }) => value);
  await wall.heard();

  const first = { kitchen: "open", bath: "101", door: "closed", camera: "on" };
  assert.deepEqual((await report(first, { key: "first" })).body, { ignored: ["kitchen", "bath", "camera"] });
  assert.deepEqual(await values(), [undefined, undefined, "closed"]);
  assert.deepEqual(await wall.heard(), [{ topic: "home" }]);
  assert.deepEqual((await report({ kitchen: "70.5", bath: "40", door: "open" })).body, { ignored: [] });
  assert.equal((await report(first, { key: "first" })).headers.get("Idempotent-Replayed"), "true");
  assert.deepEqual(await values(), ["70.5", "40", "open"]);
  await wall.heard();
  await report({ door: "open" });
  assert.deepEqual(await wall.heard(), [], "the same again is no news");
  await home.pass(31 * 60);
  await report({ door: "open" });
  assert.deepEqual(await wall.heard(), [{ topic: "home" }], "but it is when it was old");

  // The tile is about something else now, so the value goes.
  await adult.send("PUT", `/home/tiles/${door.id}`, { key: "window", label: "Window", kind: "door", expectedVersion: 1 });
  assert.deepEqual(await values(), ["70.5", "40", undefined]);

  // Reports are kept for an hour, everything else for a week.
  await home.pass(61 * 60);
  await report({ bath: "41" });
  const kept = await home.rows("SELECT json_quote(key) AS json FROM command WHERE key = 'first'");
  assert.deepEqual(kept, []);
  assert.equal((await home.rows("SELECT json_quote(key) AS json FROM command")).length, 5, "a parent's four, and the last report");
});
