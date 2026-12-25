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
  assert.deepEqual((await router.get("/credential")).body, body.credential);
  assert.deepEqual((await parent.get("/credentials")).body.items, [body.credential]);
  refused(await router.get("/children"), 403, "forbidden");
  refused(await parent.send("DELETE", `/credentials/${home.adults[0]}`), 404, "not_found");
  assert.equal((await parent.send("DELETE", `/credentials/${body.credential.id}`)).status, 204);
  refused(await router.get("/credential"), 401, "unauthorized");
});
