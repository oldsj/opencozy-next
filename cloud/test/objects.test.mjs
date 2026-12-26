// The objects answer only the app: a call has to be signed with its key, for this object, just now, and as it is.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { here, start, token } from "../local/world.mjs";
import { signed } from "../operator/signed.js";

const world = await start();
after(() => world.close());

const KEY = here.secrets.OBJECT_KEY;
const olive = { name: "Maple House", adults: [["Olive", "olive@example.test"]], children: [] };
/** Sends a call as it is, in the body or in the header, and says what came back. */
const send = async (at, [binding, name], call, signature, { inHeader = false } = {}) => {
  const headers = { ...(signature && { "X-Signed": signature }), ...(inHeader && { "X-Call": Buffer.from(call).toString("base64url") }) };
  const answer = await at.direct(binding, name, { method: "POST", headers, body: inHeader ? "a file" : call });
  return [answer.status, await answer.text()];
};

test("an object answers a call that is signed for it, and nothing else", async () => {
  const [home, other] = [await world.family(olive), crypto.randomUUID()];
  const objects = [
    { object: ["DIRECTORY", "directory"], elsewhere: ["DIRECTORY", other], call: '"Homes"', another: `{"Home":"${home.household}"}`, says: home.store },
    { object: ["HOUSEHOLD", home.store], elsewhere: ["HOUSEHOLD", other], call: '{"Operator":"Who"}', another: '{"Operator":"Holds"}', says: home.household },
  ];
  for (const { object, elsewhere, call, another, says } of objects) {
    const [binding] = object;
    const [id, otherId] = [await world.id(...object), await world.id(...elsewhere)];
    const now = Date.now();
    const good = await signed(KEY, binding, id, call);
    const wrong = {
      "not signed": undefined,
      "no signature": `${now}.`,
      "no time": good.slice(good.indexOf(".")),
      "another key": await signed(randomBytes(32).toString("base64"), binding, id, call),
      "another object": await signed(KEY, binding, otherId, call),
      "another kind of object": await signed(KEY, binding === "DIRECTORY" ? "HOUSEHOLD" : "DIRECTORY", id, call),
      "too old": await signed(KEY, binding, id, call, now - 70_000),
      "too new": await signed(KEY, binding, id, call, now + 70_000),
      "another time": good.replace(/^\d+/, (at) => Number(at) + 1),
      "another call": await signed(KEY, binding, id, another),
    };
    for (const inHeader of [false, true]) {
      const before = world.log().length;
      for (const [why, signature] of Object.entries(wrong)) assert.deepEqual(await send(world, object, call, signature, { inHeader }), [500, ""], `${binding}: ${why}`);
      const [status, text] = await send(world, object, call, good, { inHeader });
      assert.deepEqual([status, text.includes(says)], [200, true], text);
      const lines = world.log().slice(before);
      assert.equal(lines.length, Object.keys(wrong).length, lines.join("\n"));
      assert.equal(new Set(lines).size, 1, "the log doesn't say why");
      assert.match(lines[0], /^failed at crates\/worker\/src\/objects\.rs:\d+$/);
    }
  }
});

test("without a proper key the objects answer nobody, and the app asks them nothing", async () => {
  for (const OBJECT_KEY of [undefined, "c2hvcnQ="]) {
    const { OBJECT_KEY: _, ...others } = here.secrets;
    const bare = await start({ ...here, secrets: { ...others, ...(OBJECT_KEY !== undefined && { OBJECT_KEY }) } });
    try {
      for (const [object, call] of [[["DIRECTORY", "directory"], '"Homes"'], [["HOUSEHOLD", crypto.randomUUID()], '{"Operator":"Who"}']]) {
        const signature = await signed(OBJECT_KEY ?? KEY, object[0], await bare.id(...object), call);
        for (const one of [undefined, signature]) assert.deepEqual(await send(bare, object, call, one), [500, ""], `${object[0]} with ${OBJECT_KEY}`);
      }
      const answer = await bare.signIn(token("olive@example.test"));
      assert.deepEqual([answer.headers.get("Location"), answer.headers.get("Set-Cookie")], ["/login?error=sign_in_failed", null]);
    } finally {
      await bare.close();
    }
  }
});
