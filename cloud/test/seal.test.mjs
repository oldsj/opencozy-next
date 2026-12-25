// What is encrypted opens only where it belongs.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { here, start } from "../local/world.mjs";

const world = await start();
after(() => world.close());

test("a sealed value opens for its household, purpose and place only, and not when anything in it changed", async () => {
  const [maple, harbor] = await Promise.all(["Maple House", "Harbor House"].map((name) => world.family({ name, adults: [], children: [] })));
  const text = "https://calendar.example.test/made-up";
  const sealed = await maple.seal("calendar", "row 1", text);
  assert.equal(await maple.open("calendar", "row 1", sealed), text);
  assert.ok(!Buffer.from(sealed, "base64url").includes("example"));
  assert.notEqual(await maple.seal("calendar", "row 1", text), sealed, "the same twice doesn't look the same");

  await assert.rejects(maple.open("calendar", "row 2", sealed), "another row");
  await assert.rejects(maple.open("push", "row 1", sealed), "another purpose");
  await assert.rejects(harbor.open("calendar", "row 1", sealed), "another household");
  const bytes = Buffer.from(sealed, "base64url");
  for (const at of [0, 1, 25, bytes.length - 1]) {
    const changed = Buffer.from(bytes);
    changed[at] ^= 1;
    await assert.rejects(maple.open("calendar", "row 1", changed.toString("base64url")), `byte ${at}`);
  }
  for (const short of ["", sealed.slice(0, 20), sealed.slice(0, -4)]) await assert.rejects(maple.open("calendar", "row 1", short));
});

test("without a proper key nothing is sealed", async () => {
  for (const SEAL_KEY of [undefined, "c2hvcnQ="]) {
    const { SEAL_KEY: _, ...others } = here.secrets;
    const bare = await start({ ...here, secrets: { ...others, ...(SEAL_KEY !== undefined && { SEAL_KEY }) } });
    try {
      const home = await bare.family({ name: "Maple House", adults: [], children: [] });
      await assert.rejects(home.seal("calendar", "row 1", "text"), /answered 500/);
    } finally {
      await bare.close();
    }
  }
});
