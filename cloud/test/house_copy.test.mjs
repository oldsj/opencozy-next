// The copy that the house fetches: only its own family's, sealed and whole, with totals that name nobody. And a
// family comes back from it when nothing is left but the copy and the key.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { after, test } from "node:test";
import { APP_NAME } from "../local/name.mjs";
import { anHour } from "../local/things/tvs.mjs";
import { SITE, here, start, token } from "../local/world.mjs";

const world = await start();
after(() => world.close());

const refused = (answer, status, code) => assert.deepEqual([answer.status, answer.body.error?.code], [status, code], answer.text);
/** What only the operator can ask, straight at an object. */
async function operator(store, call, at = world) {
  const { status, json } = await at.object("HOUSEHOLD", store, { Operator: call });
  return { status, body: json && JSON.parse(json) };
}
const bucket = async (at = world) => (await at.server.getWorker().getEnv()).BACKUPS;

/** A house key as a parent makes one. */
async function key(home) {
  const wanted = { kind: "service", name: "Copy", scopes: ["backup:copy"], allChildren: true };
  const parent = await home.as("adult");
  refused(await parent.post("/credentials", { ...wanted, allChildren: false, childIds: home.children.slice(0, 1) }), 400, "invalid_children");
  return (await parent.made("/credentials", wanted)).secret;
}
/** Fetches as the house does. A backup isn't text, so the bytes are what counts. */
async function fetched(what, secret, at = world) {
  const answer = await at.server.fetch(`${SITE}/api/house/${what}`, { headers: { Authorization: `Bearer ${secret}` } });
  const bytes = Buffer.from(await answer.arrayBuffer());
  const text = bytes.toString();
  return { status: answer.status, headers: answer.headers, bytes, text, body: answer.headers.get("Content-Type") === "application/json" ? JSON.parse(text) : {} };
}
/** Without the line that says when. */
const numbers = ({ text }) => text.split("\n").toSpliced(1, 1).join("\n");

test("the house gets the newest backup of its own family, sealed and whole, and changes nothing by it", async () => {
  const family = (name, more) => world.family({ name, adults: [["Olive", `${name.slice(0, 5)}@example.test`]], children: ["Robin", "Wren"], ...more });
  const [maple, harbor, later] = await Promise.all([family("Maple House"), family("Harbor House"), family("Cedar House", { started: false })]);
  const [ours, theirs] = await Promise.all([key(maple), key(harbor)]);
  refused(await fetched("backup", ours), 404, "no_backup");
  for (const home of [maple, harbor]) await operator(home.store, "BackUp");
  // More than one piece, so that it doesn't go out in one go.
  await maple.rows(`WITH RECURSIVE n (n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM n WHERE n < 20)
    INSERT INTO adult (id, name, email, created, removed) SELECT 'old-' || n, hex(randomblob(40000)), n, 1, 1 FROM n`);
  await maple.pass(60);
  const { body: newest } = await operator(maple.store, "BackUp");

  const jobs = () => maple.rows("SELECT json_array(kind, key, due, tries) AS json FROM job ORDER BY kind, key");
  const before = [await maple.everything(), await jobs()];
  const [copy, other] = [await fetched("backup", ours), await fetched("backup", theirs)];
  assert.deepEqual([copy.status, copy.headers.get("Content-Type"), copy.headers.get("Cache-Control")], [200, "application/octet-stream", "no-store"]);
  assert.deepEqual([copy.headers.get("X-OpenCozy-Backup"), copy.headers.get("X-OpenCozy-Backup-Time")], [newest, newest.split("/")[1]]);
  assert.ok(copy.bytes.length > 1 << 20, "more than one piece");
  assert.equal(copy.headers.get("Content-Length"), String(copy.bytes.length));
  assert.ok(copy.bytes.equals(Buffer.from(await (await (await bucket()).get(newest)).arrayBuffer())), "as it lies there");
  for (const word of ["Maple", "Robin", "CREATE", maple.children[0]]) assert.ok(!copy.bytes.includes(word), word);
  assert.ok(other.headers.get("X-OpenCozy-Backup").startsWith(`${harbor.household}/`));
  assert.equal((await fetched("totals", ours)).status, 200);
  assert.deepEqual([await maple.everything(), await jobs()], before);

  // One that is for some of the children can't be made, and wouldn't get anything.
  const { secret: some } = await maple.as("service", { scopes: ["backup:copy"], children: maple.children.slice(0, 1) });
  const { secret: early } = await later.as("service", { scopes: ["backup:copy"] });
  await operator(later.store, "BackUp");
  for (const what of ["backup", "totals"]) {
    refused(await fetched(what, some), 403, "forbidden");
    refused(await fetched(what, early), 409, "not_started");
  }
  // More than twice what is allowed: the count starts again with each minute, which can fall in between.
  const many = await Promise.all(Array.from({ length: 15 }, () => fetched("totals", theirs)));
  const over = many.filter(({ status }) => status !== 200);
  assert.ok(over.length > 0);
  for (const answer of over) refused(answer, 429, "too_many_requests");
});

test("the totals are right and name nobody", async () => {
  const names = ["Abby", "Ash", "Robin", "J", "Zoe"];
  const home = await world.family({ name: "Willow House", adults: [["Olive", "willow@example.test"]], children: names });
  const [abby, ash, robin, , zoe] = home.children;
  const [parent, secret] = [await home.as("adult"), await key(home)];
  await home.rows(`UPDATE child SET color = 'sky' WHERE id = '${ash}'`);
  await home.rows(`UPDATE child SET archived = 1 WHERE id = '${zoe}'`);
  await parent.made(`/children/${abby}/points`, { points: 25, reason: "Raked the leaves" });
  await parent.made(`/children/${ash}/points`, { points: 4, reason: "Fed the cat" });
  await parent.post(`/children/${abby}/screen-time/grant`, { minutes: 45 });
  await anHour(parent, abby);
  const before = await fetched("totals", secret);
  assert.ok(!/move|Not /.test(before.text), "this family began here, and nothing is owed");
  await home.rows(`INSERT INTO brought (child, points, ipad, tv) VALUES ('${abby}', 12, 90, 3600), ('${ash}', 7, 0, 3600)`);
  // Owed: a reward that takes 20 of Abby's points, a chore that waits, and iPad time that has left the bank.
  const { id: rewardId } = await parent.made("/rewards", { title: "A trip to the lake", cost: 20, kind: "item" });
  const wall = await home.as("display", { scopes: ["today", "rewards"] });
  await wall.made(`/children/${abby}/redemptions`, { rewardId });
  const chore = await parent.made("/chores", { childId: ash, title: "Rake the leaves", points: 3 });
  assert.equal((await wall.post(`/today/chores/${chore.id}/complete`)).status, 200);
  await parent.post(`/children/${robin}/screen-time/grant`, { minutes: 30, startNow: true });

  const totals = await fetched("totals", secret);
  assert.deepEqual([totals.status, totals.headers.get("Content-Type"), totals.headers.get("Cache-Control")], [200, "text/plain; charset=utf-8", "no-store"]);
  assert.match(totals.text.split("\n")[1], /^[A-Z][a-z]+, [A-Z][a-z]+ \d+, 20\d\d, \d+:\d\d [AP]M E[SD]T$/);
  assert.equal(
    numbers(totals).replace(/29 min \d+ sec that/, "30 min that"), // seconds went by
    `${APP_NAME}: points and screen time

A, sky, the 1st added
  Now: points 5, iPad 45 min, TV 60 min
  When the family moved here: points 12, iPad 1 min 30 sec, TV 60 min
  Since then: points -7, iPad +43 min 30 sec, TV 0 min
  Not handed over yet: rewards for 20 points, which are off the points already

A, sky, the 2nd added
  Now: points 4, iPad 0 min, TV 0 min
  When the family moved here: points 7, iPad 0 min, TV 60 min
  Since then: points -3, iPad 0 min, TV -60 min
  Not in the points yet: 3 for finished chores that wait for a parent

R, lilac
  Now: points 0, iPad 0 min, TV 0 min
  New since the family moved here
  Not in the iPad time: 30 min that was started and isn't used up

?, peach
  Now: points 0, iPad 0 min, TV 0 min
  New since the family moved here

Archived children who aren't listed: 1

For a parent, if ${APP_NAME} is gone and the family goes on in another app:
- If that app still has the numbers from the day of the move, add or take off only what stands under "Since then". A child who is new gets "Now".
- If that app is empty, enter what stands under "Now".
`,
  );
  for (const word of [...names.filter((name) => name.length > 1), ...home.children, home.household, "Olive", "Willow", "example.test", "leaves", "movie", "lake"]) assert.ok(!totals.text.includes(word), word);
});

test("a family comes back from the house's copy where nothing is left but SEAL_KEY", async () => {
  const home = await world.family({ name: "Alder House", adults: [["Olive", "alder@example.test"]], children: ["Robin", "Wren"] });
  const [robin, wren] = home.children;
  const [parent, secret] = [await home.as("adult"), await key(home)];
  await parent.made(`/children/${robin}/points`, { points: 25, reason: "Raked the leaves" });
  await parent.made(`/children/${wren}/points`, { points: 4, reason: "Fed the cat" });
  await parent.post(`/children/${robin}/screen-time/grant`, { minutes: 45 });
  await anHour(parent, wren);
  await home.rows(`INSERT INTO brought (child, points, ipad, tv) VALUES ('${robin}', 5, 90, 60)`);
  const has = async (someone) => {
    const { children } = (await someone.get("/household/since-switch")).body;
    return children.map(({ name, points, ipadSeconds, tvSeconds }) => [name, points.now, ipadSeconds.now, tvSeconds.now]);
  };
  assert.deepEqual(await has(parent), [["Robin", 25, 2700, 0], ["Wren", 4, 0, 3600]]);
  await operator(home.store, "BackUp");
  const [copy, totals] = [await fetched("backup", secret), await fetched("totals", secret)];

  // Another account: another bucket, another Directory and other keys. What the README says, step by step.
  const { SEAL_KEY } = here.secrets;
  const secrets = { ...here.secrets, SEAL_KEY, ADDRESS_KEY: randomBytes(32).toString("hex"), OBJECT_KEY: randomBytes(32).toString("base64") };
  const elsewhere = await start({ ...here, secrets });
  try {
    const name = copy.headers.get("X-OpenCozy-Backup");
    await (await bucket(elsewhere)).put(name, copy.bytes);
    const store = crypto.randomUUID();
    assert.equal((await operator(store, { Restore: name }, elsewhere)).status, 200);
    assert.equal((await operator(store, { TakeOver: { lost: true, parents: [] } }, elsewhere)).status, 204);
    const signedIn = await elsewhere.signIn(token("alder@example.test"));
    assert.equal(signedIn.headers.get("Location"), "/");
    const Cookie = signedIn.headers.get("Set-Cookie").split(";")[0];
    const again = { get: (path) => elsewhere.send("GET", `/api${path}`, { headers: { Cookie } }) };
    assert.deepEqual(await has(again), [["Robin", 25, 2700, 0], ["Wren", 4, 0, 3600]]);
    // The house's own key works there too, and what it hears is the same.
    assert.equal(numbers(await fetched("totals", secret, elsewhere)), numbers(totals));
  } finally {
    await elsewhere.close();
  }
});
