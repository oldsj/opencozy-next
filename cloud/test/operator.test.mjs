// The operator's way in: only for the one person whom Access lets through, only for a while, and gone at the end,
// whatever happens.
import assert from "node:assert/strict";
import { generateKeyPairSync, randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { experimental_readRawConfig } from "wrangler";
import * as access from "../local/outside/access.mjs";
import * as apple from "../local/outside/apple.mjs";
import { here, start, token } from "../local/world.mjs";
import { operate, wrong } from "../operator/ask.mjs";

const { rawConfig } = experimental_readRawConfig({ config: fileURLToPath(new URL("../operator/wrangler.jsonc", import.meta.url)) });
const { team } = access;
const url = "https://operator.example.test";
const settings = { ACCESS_TEAM: team, OPERATOR_AUDIENCE: "the-operators-audience", OPERATOR_EMAIL: "kit@example.test" };
/** The operator's token for this Worker, or one with something wrong. */
const kit = ({ email = "kit@example.test", claims, ...more } = {}) => token(email, { claims: { aud: [settings.OPERATOR_AUDIENCE], ...claims }, ...more });

const worker = ({ UNTIL, ...secrets }, name = rawConfig.name) => ({
  config: { ...rawConfig, name, main: "operator/worker.js", vars: UNTIL === undefined ? {} : { UNTIL } },
  secrets: { OBJECT_KEY: here.secrets.OBJECT_KEY, ...secrets },
});
/** Straight to the Worker, as if Access weren't there. */
const past = (world, name = rawConfig.name) => (path, options) => world.server.getWorker(name).fetch(url + path, options);
/** Through Access, which stands in front of the Worker's address. `ended` is when it doesn't take the token any more. */
const through = (world, door) => async (path, { headers: { "cf-access-token": shown, ...headers }, ...options }) => {
  assert.equal(options.redirect, "manual", "or the token goes along");
  if (!shown || door.ended) return access.loginPage();
  return past(world)(path, { ...options, headers: { ...headers, "Cf-Access-Jwt-Assertion": shown } });
};

/** Runs `questions` as somebody who types and reads: `ask` types a line and gives what was said until the next. */
async function session(questions, { way = through, ...more } = {}) {
  const [said, typed, removed, door] = [[], [], [], { ended: false }];
  let world, wake, all, open;
  const wait = () => new Promise((resolve) => { wake = resolve; });
  const ask = (line) => new Promise((resolve) => { typed.push({ line, resolve }); wake?.(); });
  async function* lines() {
    let over = false;
    all = questions({ ask, world, door }).finally(() => { over = true; wake?.(); });
    all.catch(() => {}); // it is thrown below
    while (!over || typed.length > 0) {
      if (typed.length === 0) { await wait(); continue; }
      const [{ line, resolve }, before] = [typed.shift(), said.length];
      yield line;
      resolve(said.slice(before));
    }
  }
  const deploy = async (vars) => {
    open = vars.UNTIL - Date.now();
    world = await start({ ...here, beside: [worker({ ...vars, ...settings })] });
    return { url, send: way(world, door) };
  };
  const signIn = async (at) => {
    assert.deepEqual([at, way], [url, through], "nobody signs in where Access isn't");
    return kit();
  };
  const remove = async ({ leftOver }) => { removed.push(leftOver); };
  const error = await operate({ lines: lines(), say: (line) => said.push(line), team, deploy, signIn, remove, ...more }).then(() => undefined, (error) => error);
  if (!error) await all;
  await world.close();
  assert.deepEqual(removed, [true, false], "before and after, always");
  assert.ok(open <= 30 * 60_000, "open for longer than half an hour");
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
  const { error, said } = await session(async ({ ask, world }) => {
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

    // The one from before is a copy now. Its name is shown, and what would erase it.
    const change = (store, sql) => world.object("HOUSEHOLD", store, { Local: { Rows: `UPDATE ${sql} RETURNING 'true' AS json` } });
    const holds = async () => {
      const [held, ...words] = await ask(`${object} "Holds"`);
      return { ...JSON.parse(held.slice(4)), words };
    };
    const { name: whose, changed, home, words: [how, ...more] } = await holds();
    assert.deepEqual([whose, home, more], ["Maple House", { object: second, changed, backup: name }, []]);
    const [, erase] = /: (\S+ \{"Erase":.+)$/.exec(how);
    // Somebody did something here after that backup, and later also at the home.
    await change(object, "credential SET created = created + 3600");
    const newer = await holds();
    assert.ok(newer.changed > changed && newer.home.changed === changed);
    assert.match(newer.words[0], /^CAREFUL: this one is newer.* on \w+, .*and the home that would stay on \w+, /);
    await change(second, "credential SET created = created + 7200");
    assert.match((await holds()).words[0], /^CAREFUL: this one last changed on .*was filled from the backup of \w+, .*only here/);
    assert.equal((await holds()).words[1], how, "it is still theirs to decide");
    await change(second, "backup SET resting = 1");
    assert.deepEqual((await holds()).words, ["No other object says that it is this family's home, so this one can't be erased now."]);
    await change(second, "backup SET resting = 0");
    assert.deepEqual([await ask(erase), await ask(erase)], [['200 {"empty":true}'], ['200 {"empty":true}']]);
    assert.match((await ask(`${second} "Holds"`))[1], /can't be erased/);
    assert.equal(JSON.parse(await ask("families"))[0].object, second);
  });
  assert.equal(error, undefined);
  const names = said.filter((line) => /^200 .*"name":"Maple House"/.test(line));
  assert.equal(names.length, 6);
  said.splice(0, said.length, ...said.filter((line) => !names.includes(line)));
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

test("a family that was made halfway is finished in the same object", async () => {
  const [household, object] = [crypto.randomUUID(), crypto.randomUUID()];
  const { error } = await session(async ({ ask, world }) => {
    // It ended right after the Directory had heard of it.
    await world.object("DIRECTORY", "directory", { Make: { household, store: object, started: false } });
    const [made] = await ask(`${object} ${file(maple)}`);
    assert.equal(JSON.parse(made.slice(4)).household, household);
    assert.equal((await world.signIn(token("olive@example.test"))).headers.get("Location"), "/");
    // Or right before it could answer.
    assert.deepEqual(await ask(`${object} ${file(maple)}`), [made]);
    assert.match((await ask(`${object} ${file({ ...maple, name: "Harbor House" })}`))[0], /^409 .*not_empty/);
    assert.deepEqual(JSON.parse(await ask("families")), [{ household, object, started: false }]);
  }, { goOn: true });
  assert.equal(error, undefined);
});

test("a parent who is added from outside comes into the family that was meant, and the others hear of it", async () => {
  const { error, said } = await session(async ({ ask, world }) => {
    const home = await world.family({ name: "Maple House", adults: [["Olive", "olive@example.test"]], children: ["Robin"] });
    await world.family({ name: "Harbor House", adults: [["Ash", "ash@example.test"]], children: [] });
    const [phone, address] = [await home.as("phone"), randomBytes(32).toString("hex")];
    assert.equal((await phone.send("PUT", "/phone/session/push", { token: address, environment: "production" })).status, 200);
    const enters = async () => (await world.signIn(token("basil@example.test"))).headers.get("Location");
    const add = async (parent, family) => {
      const [warning] = await ask(`${home.store} ${outside(JSON.stringify({ AddParent: parent }))}`);
      assert.ok(warning.includes(home.household), warning);
      return (await ask(family)).at(-1);
    };
    const basil = { name: "Basil", email: "Basil@Example.test" };
    assert.match(await add(basil, "yes"), /Nothing was changed/);
    assert.match(await add({ ...basil, email: "ash@example.test" }, home.household), /^409 .*address_unavailable/);
    assert.match(await add({ ...basil, email: "basil" }, home.household), /^422 .*bad_parent/);
    assert.equal(await enters(), "/login?error=no_adult");
    assert.match(await add(basil, home.household), /^200 /);
    assert.equal(await enters(), "/");
    assert.deepEqual((await apple.to(address)).map(({ payload }) => payload.aps.alert.title), ["A parent was added"]);
  }, { goOn: true });
  assert.equal(error, undefined);
  assert.doesNotMatch(said.join("\n"), /Olive|Basil|Maple|example\.test/i);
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

test("it answers one person, with a token made for it alone, and only while its time runs", async () => {
  const now = Math.floor(Date.now() / 1000);
  const made = (minutes) => ({ iat: now - minutes * 60, nbf: now - minutes * 60, exp: now + 2_592_000 });
  const right = { UNTIL: Date.now() + 60_000, ...settings };
  const shut = [{ ...right, UNTIL: Date.now() - 1 }, ...Object.keys(right).flatMap((name) => [{ ...right, [name]: "" }, { ...right, [name]: undefined }])];
  const world = await start({ ...here, beside: [right, ...shut].map((one, n) => worker(JSON.parse(JSON.stringify(one)), `door-${n}`)) });
  const asks = async (token, { door = 0, path = "/families", headers = { "X-Operator": "ask" } } = {}) =>
    (await past(world, `door-${door}`)(path, { headers: { ...headers, ...(token !== undefined && { "Cf-Access-Jwt-Assertion": token }) } })).status;

  for (const good of [kit(), kit({ email: "Kit@Example.test" }), kit({ claims: made(29) })]) assert.equal(await asks(good), 200);
  for (const n of shut.keys()) assert.equal(await asks(kit(), { door: n + 1 }), 401, JSON.stringify(shut[n]));

  const [head, body] = kit({ header: { alg: "none" } }).split(".");
  const bad = {
    "no token": undefined,
    "an empty one": "",
    "a guess": "guess",
    "the app's": token("kit@example.test"),
    "for the app too": kit({ claims: { aud: [settings.OPERATOR_AUDIENCE, access.audience] } }),
    "for nothing": kit({ claims: { aud: undefined } }),
    "somebody else's": kit({ email: "olive@example.test" }),
    "an address that looks the same": kit({ email: "\u212ait@example.test" }),
    "a program's": kit({ claims: { email: undefined, common_name: "made-up.access" } }),
    "another team's": kit({ claims: { iss: "https://other.cloudflareaccess.com" } }),
    "another key's": kit({ key: generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey }),
    "not signed": `${head}.${body}.`,
    "it says that it isn't signed": kit({ header: { alg: "none" } }),
    "changed after it was signed": [kit().split(".")[0], kit({ claims: { exp: now + 60 } }).split(".")[1], kit().split(".")[2]].join("."),
    "over": kit({ claims: { iat: now - 120, nbf: now - 120, exp: now - 60 } }),
    "good for a month, but 31 minutes old": kit({ claims: made(31) }),
    "without an end": kit({ claims: { exp: undefined } }),
    "without a beginning": kit({ claims: { iat: undefined } }),
  };
  for (const [what, token] of Object.entries(bad)) assert.equal(await asks(token), 401, what);
  for (const path of ["/backups", "/ask/x", "/import/x/keep", "/"]) assert.equal(await asks(undefined, { path }), 401, path);
  assert.equal(await asks(kit(), { headers: {} }), 401, "a page in their browser");
  await world.close();
});

test("it says why nobody gets in, and what is over", async () => {
  const none = async () => {};
  assert.match((await session(none, { way: (world) => past(world) })).error.message, /^Access doesn't stand in front of https:\/\/operator\.example\.test,/);
  assert.match((await session(none, { team: "other" })).error.message, /leads to https:\/\/made-up\.cloudflareaccess\.com and not/);
  assert.match((await session(none, { minutes: 0, patience: 0 })).error.message, /^You signed in, but .* doesn't let you in/);

  const { said, error } = await session(async ({ ask, door }) => {
    assert.deepEqual(await ask("families"), ["[]"]);
    door.ended = true;
    await ask(`new ${file(maple)}`);
    assert.fail("it went on");
  }, { goOn: true });
  assert.match(error.message, /^Your sign-in at Access has ended, so that wasn't asked/);
  assert.match(said.at(-1), /^The new object is /);
});

test("it doesn't start without its settings", () => {
  const good = { OBJECT_KEY: here.secrets.OBJECT_KEY, ...settings };
  assert.equal(wrong(good), undefined);
  for (const name of Object.keys(good)) assert.match(wrong({ ...good, [name]: undefined }), new RegExp(name));
  assert.match(wrong({ ...good, ACCESS_TEAM: "example.test/" }), /ACCESS_TEAM/);
});
