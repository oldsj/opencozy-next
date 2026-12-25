// Parents: an address belongs to one household, and a household always keeps a parent who can sign in.
import assert from "node:assert/strict";
import { after, test } from "node:test";
import { start, token } from "../local/world.mjs";

const world = await start();
after(() => world.close());

const maple = await world.family({ name: "Maple House", adults: [["Olive", "olive@example.test"], ["Ash", "ash@example.test"]], children: ["Robin"] });
const harbor = await world.family({ name: "Harbor House", adults: [["Cora", "cora@example.test"]], children: ["Wren"] });
const [olive, cora] = [await maple.as("adult"), await harbor.as("adult")];

/** The household that a sign-in with this address leads to, or why there is none. */
const leadsTo = async (email) => {
  const answer = await world.signIn(token(email));
  const session = answer.headers.get("Set-Cookie")?.split(";")[0];
  if (!session) return answer.headers.get("Location");
  return (await world.send("GET", "/api/household", { headers: { Cookie: session } })).body.name;
};
const NOWHERE = "/login?error=no_adult";
const refused = (answer, why) => assert.deepEqual([answer.status, answer.body.error?.code], [409, why], answer.text);

test("an address is a parent's in one household, and the refusal doesn't say which", async () => {
  const before = await maple.everything();
  const add = (email) => olive.post("/adults", { name: "Somebody", email });
  const answers = [await add("cora@example.test"), await add("CORA@example.test"), await add("ash@example.test")];
  const [, ash] = maple.adults;
  answers.push(await olive.send("PUT", `/adults/${ash}`, { name: "Ash", email: "cora@example.test" }));
  for (const answer of answers) {
    refused(answer, "address_unavailable");
    assert.deepEqual(answer.body, answers[0].body, "the same words, also for one of their own");
  }
  assert.deepEqual(await maple.everything(), before);
  assert.equal(await leadsTo("cora@example.test"), "Harbor House");
  assert.equal(await leadsTo("ash@example.test"), "Maple House");

  // Both want it in the same moment: one gets it, and it leads there.
  for (const n of [1, 2, 3, 4]) {
    const wanted = { name: "Fern", email: `fern${n}@example.test` };
    const both = await Promise.all([olive, cora].map((one) => one.post("/adults", wanted)));
    assert.deepEqual(both.map((answer) => answer.status).sort(), [201, 409], `${both[0].text} ${both[1].text}`);
    assert.equal(await leadsTo(wanted.email), both[0].status === 201 ? "Maple House" : "Harbor House");
  }
});

test("with a new address, only that one gets in", async () => {
  const [, ash] = maple.adults;
  const phone = await maple.as("phone", { adult: ash });
  assert.equal((await phone.get("/today")).status, 200);
  assert.equal((await olive.send("PUT", `/adults/${ash}`, { name: "Ash B", email: "ash@example.test" })).status, 200);
  assert.equal((await phone.get("/today")).status, 200, "another name ends nothing");

  const changed = await olive.send("PUT", `/adults/${ash}`, { name: "Ash", email: "Ash.New@example.test" });
  assert.deepEqual([changed.status, changed.body.email], [200, "ash.new@example.test"], changed.text);
  assert.equal((await phone.get("/today")).status, 401);
  assert.equal(await leadsTo("ash@example.test"), NOWHERE);
  assert.equal(await leadsTo("ash.new@example.test"), "Maple House");
  assert.equal((await cora.post("/adults", { name: "Ash", email: "ash@example.test" })).status, 201, "the old one is free");
});

test("nobody can shut themselves out, so one parent always stays", async () => {
  const [one] = harbor.adults;
  const doors = async () => (await world.object("DIRECTORY", "directory", { Home: harbor.household })).Home.doors.length;
  const before = await doors();
  refused(await cora.send("DELETE", `/adults/${one}`), "own_account");
  refused(await cora.send("PUT", `/adults/${one}`, { name: "Cora", email: "cora.new@example.test" }), "own_account");
  assert.equal(await doors(), before, "that address is kept for them, and a restore must not take it for a parent's");
  assert.equal((await cora.send("PUT", `/adults/${one}`, { name: "Cora B", email: "cora@example.test" })).status, 200);
  assert.equal(await leadsTo("cora@example.test"), "Harbor House");
  // The way to a new address: add it, sign in with it, and remove the old one.
  const { id } = await cora.made("/adults", { name: "Cora", email: "cora.new@example.test" });
  const renewed = await harbor.as("adult", { adult: id });
  assert.equal((await renewed.send("DELETE", `/adults/${one}`)).status, 204);
  assert.equal((await cora.get("/today")).status, 401);
  assert.equal(await leadsTo("cora@example.test"), NOWHERE);
  assert.equal(await leadsTo("cora.new@example.test"), "Harbor House");
});
