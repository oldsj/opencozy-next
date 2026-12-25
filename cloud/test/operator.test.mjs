// The operator's way in: only with the key, only for a while, and gone at the end, whatever happens.
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { experimental_readRawConfig } from "wrangler";
import { here, start, token } from "../local/world.mjs";
import { operate } from "../operator/ask.mjs";

const { rawConfig } = experimental_readRawConfig({ config: fileURLToPath(new URL("../operator/wrangler.jsonc", import.meta.url)) });
const beside = (vars) => ({ ...here, beside: [{ config: { ...rawConfig, main: "operator/worker.js", vars } }] });
const sender = (world) => (path, options) => world.server.getWorker(rawConfig.name).fetch(`https://operator.example.test${path}`, options);

/** Runs `questions` as somebody who types and reads: `ask` types a line and gives what was said until the next. */
async function session(questions, settings = {}) {
  const [said, typed, removed] = [[], [], []];
  let world, wake, all;
  const wait = () => new Promise((resolve) => { wake = resolve; });
  const ask = (line) => new Promise((resolve) => { typed.push({ line, resolve }); wake?.(); });
  async function* lines() {
    let over = false;
    all = questions({ ask, world, send: sender(world) }).finally(() => { over = true; wake?.(); });
    all.catch(() => {}); // it is thrown below
    while (!over || typed.length > 0) {
      if (typed.length === 0) { await wait(); continue; }
      const [{ line, resolve }, before] = [typed.shift(), said.length];
      yield line;
      resolve(said.slice(before));
    }
  }
  const deploy = async (vars) => {
    world = await start(beside(vars));
    return sender(world);
  };
  const remove = async ({ leftOver }) => { removed.push(leftOver); };
  const error = await operate({ lines: lines(), say: (line) => said.push(line), deploy, remove, ...settings }).then(() => undefined, (error) => error);
  if (!error) await all;
  await world.close();
  assert.deepEqual(removed, [true, false], "before and after, always");
  return { said, error };
}

const outside = (text) => {
  const path = join(mkdtempSync(join(tmpdir(), "opencozy-family-")), "file");
  writeFileSync(path, text);
  return `@${path}`;
};
const file = (family) => outside(JSON.stringify({ Make: family }, null, 2));
const robin = crypto.randomUUID();
const maple = { name: "Maple House", zone: "America/New_York", parents: [{ name: "Olive", email: "Olive@Example.test" }], children: [{ id: robin, name: "Robin" }, { name: "Wren", color: "lilac" }] };

test("the operator makes a family, starts it, and moves it to another object", async () => {
  const { error, said } = await session(async ({ ask, send, world }) => {
    for (const headers of [{}, { Authorization: "" }, { Authorization: "guess" }]) {
      for (const path of ["/families", "/backups", "/ask/x"]) assert.equal((await send(path, { headers })).status, 404, path);
    }
    const [where, made] = await ask(`new ${file(maple)}`);
    const object = where.split(" ").at(-1);
    const { household, parents, children } = JSON.parse(made.slice(4));
    assert.deepEqual([parents.length, children[0], children.length], [1, robin, 2]);

    const totals = children.map((child) => ({ child, points: 0, ipad: 0, tv: child === robin ? 90 : 0 }));
    const lines = [{ move: { format: 1 } }, { time: { child: robin, screen: "tv", seconds: 90 } }, { totals }];
    const moves = outside(lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
    assert.match((await ask(`${object} try-import ${moves}`))[0], /^200 .*"kept":false.*"match":true/);
    assert.match((await ask(`${object} import ${moves}`))[0], /gets what is in the file, once/);
    assert.match((await ask(household))[0], /^200 .*"kept":true.*"match":true/);

    const enters = async () => (await world.signIn(token("olive@example.test"))).headers.get("Set-Cookie").split(";")[0];
    const get = (path, Cookie) => world.send("GET", `/api${path}`, { headers: { Cookie } });
    const before = await enters();
    assert.deepEqual((await get("/started", before)).body, { started: false });
    assert.equal((await get("/chores", before)).body.error.code, "not_started");
    assert.deepEqual(await ask(`${object} {"Started": true}`), ["204"]);
    const after = await enters(); // the Worker remembers the other one's for a minute
    assert.deepEqual((await get("/children", after)).body.items.map(({ id, name, color }) => [id === robin, name, color]), [[true, "Robin", "sky"], [false, "Wren", "lilac"]]);

    const [backup] = await ask(`${object} "BackUp"`);
    const name = JSON.parse(backup.slice(4));
    assert.deepEqual(JSON.parse(await ask("backups")).map((one) => [one.backup, one.object]), [[name, object]]);
    const [other, asks] = await ask(`new ${JSON.stringify({ Restore: name })}`);
    assert.match(asks, new RegExp(`${household} as it was on \\w+, \\w+ \\d+, 20\\d\\d`));
    assert.match((await ask(household)).at(-1), /^200 /);
    const second = other.split(" ").at(-1);
    assert.match((await ask(`${second} {"TakeOver": {"lost": false, "parents": []}}`)).at(-1), /filled with the backup from \w+, /);
    assert.deepEqual(await ask(household), ["204"]);
    assert.deepEqual(JSON.parse(await ask("families")), [{ household, object: second, started: true }]);
    await ask(`${second} {"Started": false}`);
    assert.deepEqual(await ask(household), ["204"]);
    assert.equal(JSON.parse(await ask("families"))[0].started, false);
  });
  assert.equal(error, undefined);
  for (const person of ["Olive", "Robin", "Maple"]) assert.ok(!said.join("\n").toLowerCase().includes(person.toLowerCase()), person);
});

test("a family that is refused leaves nothing behind", async () => {
  const [olive] = maple.parents;
  const wrong = [
    [{ children: Array.from({ length: 21 }, (_, at) => ({ name: `Child ${at}` })) }, /^409 .*too_many_children/],
    [{ children: [maple.children[0], { ...maple.children[0], name: "Wren" }] }, /^422 .*same_twice/],
    [{ parents: [olive, { name: "Basil", email: "olive@example.test" }] }, /^422 .*same_twice/],
  ];
  const { error } = await session(async ({ ask }) => {
    for (const [change, refusal] of wrong) assert.match((await ask(`new ${file({ ...maple, ...change })}`))[1], refusal);
    assert.deepEqual(await ask("families"), ["[]"]);
  }, { goOn: true });
  assert.equal(error, undefined);
});

test("a refusal ends it, and what can't be undone wants the family's ID", async () => {
  const taken = await session(async ({ ask }) => {
    assert.match((await ask(`new ${file(maple)}`))[1], /^200 /);
    await ask(`new ${file({ ...maple, name: "Harbor House" })}`);
    assert.fail("it went on");
  });
  assert.equal(taken.error.message, "Stopped there.");
  assert.match(taken.said.at(-1), /^409 .*address_unavailable/);

  const { error, said } = await session(async ({ ask }) => {
    const [where, made] = await ask(`new ${file(maple)}`);
    const object = where.split(" ").at(-1);
    await ask(`${object} {"Started": true}`);
    await ask(`${object} {"Started": false}`);
    await ask("yes");
    assert.fail(`it went on with ${made}`);
  });
  assert.equal(error.message, "Stopped there.");
  assert.match(said.at(-1), /Nothing was changed/);

  const elsewhere = mkdtempSync(join(tmpdir(), "opencozy-repository-"));
  mkdirSync(join(elsewhere, ".git"));
  writeFileSync(join(elsewhere, "family.json"), "{}");
  for (const path of [fileURLToPath(new URL("../package.json", import.meta.url)), join(elsewhere, "family.json")]) {
    const inside = await session(async ({ ask }) => ask(`new @${path}`));
    assert.match(inside.said.at(-1), /in a Git repository/, path);
  }
});

test("without its hash or its time, and after its time, it answers nobody", async () => {
  const { error } = await session(async () => {}, { minutes: 0, patience: 0 });
  assert.match(error.message, /doesn't answer/);
  const later = Date.now() + 60_000;
  for (const vars of [{}, { UNTIL: later }, { UNTIL: later, KEY_HASH: "" }, { KEY_HASH: "00".repeat(32) }]) {
    const world = await start(beside(vars));
    for (const headers of [{}, { Authorization: "" }]) assert.equal((await sender(world)("/families", { headers })).status, 404, JSON.stringify(vars));
    await world.close();
  }
});
