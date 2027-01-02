// The Worker itself: what it logs, what every answer carries, and what would ship.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { after, test } from "node:test";
import { each, here, shipped, start, token } from "../local/world.mjs";
import { closed as built } from "../local/build.mjs";
import { SCOPES, operations } from "../local/contract.mjs";

const world = await start();
after(() => world.close());

test("nothing that a person wrote reaches the log, also when something breaks", async () => {
  const MARK = "marmalade";
  const email = `${MARK}@example.test`;
  const home = await world.family({ name: MARK, adults: [[MARK, email]], children: [MARK] });
  const adult = await home.as("adult", { label: MARK });
  await world.signIn(token(email), { path: `/signin?next=/${MARK}` });
  await world.signIn(token(`${MARK}@another.example`));
  const chore = await adult.post("/chores", { childId: home.children[0], title: MARK, points: 1 });
  await adult.post(`/today/chores/${chore.body.id}/complete`);
  await adult.post(`/children/${home.children[0]}/points`, { points: -1000, reason: MARK });
  for (const caller of [adult, await home.as("service", { scopes: SCOPES }), await home.as("device")]) {
    await each(operations, async ({ method, path }) => {
      const marked = path.replace(/\{\w+\}/g, MARK);
      const body = method === "GET" ? undefined : { name: MARK, title: MARK, [MARK]: MARK };
      await caller.send(method, `${marked}?${MARK}=${MARK}`, body, { headers: { [MARK]: MARK } });
    });
  }
  await world.send("GET", `/api/${MARK}`);
  // Errors whose own text would quote what was sent or what is in the database.
  const failed = [
    ["HOUSEHOLD", home.store, MARK],
    ["HOUSEHOLD", home.store, { Local: { Rows: `SELECT ${MARK}` } }],
    ["HOUSEHOLD", home.store, { Local: { Rows: `SELECT '${MARK}' AS json` } }],
    ["DIRECTORY", "directory", { Find: { [MARK]: MARK } }],
  ];
  for (const call of failed) await assert.rejects(world.object(...call));

  const lines = world.log();
  const broken = lines.filter((line) => /^failed at crates\/worker\/src\/[\w/]+\.rs:\d+$/.test(line));
  assert.equal(broken.length, failed.length, broken.join("\n"));
  const odd = lines.filter((line) => !broken.includes(line) && !/^\w+ \d{3} \d+ms [\w-]+$/.test(line));
  assert.deepEqual(odd, []);
  assert.ok(!JSON.stringify(world.server.getLogs()).includes(MARK));
});

test("a crash hurts one request, and nothing of a half-done change stays", async () => {
  const home = await world.family({ name: "Maple House", adults: [["Olive", "olive@example.test"]], children: ["Robin"] });
  const adult = await home.as("adult");
  const before = await home.everything();
  await home.crash();
  assert.deepEqual(await home.everything(), before);
  assert.equal((await adult.post("/children", { name: "Wren" })).status, 201);
  assert.equal(world.log().filter((line) => /^panic at crates\/worker\/src\/household\/local\.rs:\d+$/.test(line)).length, 1, world.log().slice(-5).join("\n"));
});

test("the web app's files carry what the Worker's own answers carry", async () => {
  const api = await world.send("GET", "/api/nothing");
  const safe = [...api.headers].filter(([name]) => /^(content-security-policy|strict-transport|x-|referrer|cross-origin|permissions)/.test(name));
  assert.equal(safe.length, 8);
  const { text: page } = await world.send("GET", "/");
  for (const path of ["/", "/display", "/kid", "/manage/chores", "/assets/app.js", "/sw.js"]) {
    const answer = await world.send("GET", path);
    assert.equal(answer.status, 200, path);
    assert.equal(answer.text === page, !path.endsWith(".js"), path);
    for (const [name, value] of safe) assert.equal(answer.headers.get(name), value, `${path}: ${name}`);
    assert.equal(/immutable/.test(answer.headers.get("Cache-Control")), path.startsWith("/assets/"), path);
  }
  const worker = await world.send("GET", "/sw.js");
  assert.match(worker.headers.get("Content-Type"), /javascript/);
  assert.equal(worker.headers.get("Cache-Control"), "no-cache");
  // Never the page in place of a script that a new version of the app no longer has.
  for (const path of ["/assets/gone.js", "/gone.js"]) assert.equal((await world.send("GET", path)).status, 404, path);
});

test("the Worker that would ship is closed, and has nothing that is only for tests", async () => {
  // Anything new in the settings has to be thought about here first: it may open a way in or out.
  const settings = ["$schema", "assets", "build", "compatibility_date", "compatibility_flags", "durable_objects", "exports", "main", "name", "observability", "preview_urls", "r2_buckets", "ratelimits", "send_metrics", "vars", "workers_dev"];
  assert.deepEqual(Object.keys(shipped).sort(), settings);
  assert.deepEqual([shipped.workers_dev, shipped.preview_urls], [false, false]);
  assert.deepEqual(shipped.compatibility_flags, ["global_fetch_strictly_public"]);
  assert.deepEqual(shipped.observability, { enabled: true, logs: { invocation_logs: false }, traces: { enabled: false } });
  assert.deepEqual(shipped.vars, { HOST: "", ACCESS_TEAM: "", ACCESS_AUDIENCE: "", ACCESS_CLAUDE_AUDIENCE: "", APNS_KEY_ID: "", APNS_TEAM_ID: "", APNS_TOPIC: "", GOOGLE_CLIENT_ID: "", AI_HELP: "", AI_SERVICE: "", AI_MODEL: "" });
  assert.deepEqual(shipped.ratelimits.map(({ name, simple }) => [name, simple.limit, simple.period]), [["TRIES", 90, 60], ["DOORS", 300, 60], ["COPIES", 6, 60]]);
  assert.deepEqual(shipped.r2_buckets, [{ binding: "BACKUPS", bucket_name: "opencozy-backups" }]);
  assert.deepEqual(shipped.assets.run_worker_first, ["/api/*", "/mcp", "/signin", "/.well-known/*"]);
  assert.equal(shipped.build.command, "worker-build --release");
  const { devDependencies } = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  for (const version of Object.values(devDependencies)) assert.match(version, /^\d+\.\d+\.\d+$/);

  const closed = await start({ config: { ...shipped, main: built } });
  try {
    for (const path of ["/signin", "/api/auth/me", "/api/nothing"]) assert.equal((await closed.signIn(token("olive@example.test"), { path })).status, 421);
  } finally {
    await closed.close();
  }
  const set = await start({ config: { ...shipped, main: built, vars: here.config.vars }, secrets: here.secrets });
  try {
    await assert.rejects(set.family({ name: "Maple House", adults: [["Olive", "olive@example.test"]], children: [] }), /answered 500/);
    assert.equal((await set.signIn(token("olive@example.test"))).headers.get("Location"), "/login?error=no_adult");
  } finally {
    await set.close();
  }
});
