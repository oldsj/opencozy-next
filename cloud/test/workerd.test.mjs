// The app outside Cloudflare: the same build in plain workerd, as somebody would run it at home, keeps what it was told.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { cpSync, mkdirSync, writeFileSync } from "node:fs";
import { createServer } from "node:net";
import { join } from "node:path";
import { after, test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import workerd from "workerd"; // the one that wrangler brings along
import { temporary } from "../local/temp.mjs";
import { here, page, reach, start } from "../local/world.mjs";

/** The app, and a way to its objects as in `local/direct.mjs`. */
const ENTRY = `
import App from "./index.js";
import direct from "./direct.mjs";
export * from "./index.js";
const ours = App.prototype.fetch;
export default class extends App {
  fetch(request) {
    return request.headers.has("X-Direct") ? direct.fetch(request, this.env) : ours.call(this, request);
  }
}`;

const freePort = () =>
  new Promise((found) => {
    const server = createServer().listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      server.close(() => found(port));
    });
  });

test("in plain workerd the app counts tries, and keeps a family over a hard stop", async () => {
  const [folder, port] = [temporary("workerd"), await freePort()];
  const [app, data, url] = [join(folder, "app"), join(folder, "data"), new URL(`http://localhost:${port}`)];
  mkdirSync(data);
  cpSync("crates/worker/build-local", app, { recursive: true });
  cpSync("local/direct.mjs", join(app, "direct.mjs"));
  writeFileSync(join(app, "entry.js"), ENTRY);
  // What ships, without what only wrangler knows. The made-up secrets are plain settings here.
  const { $schema, build, send_metrics, workers_dev, preview_urls, observability, vars, assets, ...shipped } = here.config;
  const config = { ...shipped, main: "entry.js", no_bundle: true, assets: { ...assets, directory: page() }, vars: { ...vars, ...here.secrets, HOST: url.host } };
  writeFileSync(join(app, "wrangler.json"), JSON.stringify(config));

  const ask = (path, options) => reach(new URL(path, url), options);
  let running;
  const up = async () => {
    const said = [];
    running = spawn(workerd.default, ["serve", join(app, "wrangler.json"), "--experimental", `--data-dir=${data}`, `--socket-addr=http=127.0.0.1:${port}`]);
    for (const stream of [running.stdout, running.stderr]) stream.on("data", (text) => said.push(text));
    for (const end = Date.now() + 20_000; !(await ask("/api/nothing").catch(() => false)); await wait(20)) {
      if (running.exitCode !== null || Date.now() > end) throw new Error(`workerd didn't start: ${said.join("")}`);
    }
  };
  const kill = () => new Promise((gone) => running.once("exit", gone).kill("SIGKILL"));
  after(() => running.kill("SIGKILL"));

  await up();
  const server = {
    listen: async () => ({ url }),
    fetch: (address, options) => ask(new URL(address).pathname, options),
    getWorker: () => ({ fetch: (address, options) => ask(new URL(address).pathname, { ...options, headers: { ...options.headers, "X-Direct": "yes" } }) }),
  };
  const world = await start({ config: here.config, secrets: here.secrets, site: url.origin, server });

  const { limit } = here.config.ratelimits.find(({ name }) => name === "DOORS").simple;
  const headers = { "CF-Connecting-IP": "203.0.113.7", Authorization: `Bearer ocp_${randomBytes(32).toString("base64url")}` };
  const answers = new Set();
  // Twice as many as are allowed: the count starts again with each minute, which can fall in between.
  for (let i = 0; i <= 2 * limit; i++) answers.add((await world.send("GET", "/api/today", { headers })).status);
  assert.deepEqual([...answers].sort(), [401, 429]);

  const home = await world.family({ name: "Maple House", adults: [["Olive", "olive@example.test"]], children: ["Robin"] });
  const phone = await home.as("phone");
  await phone.made("/chores", { childId: home.children[0], title: "Feed the cat", points: 2 });
  await kill(); // right after the answer
  await up();
  const { status, text } = await phone.get("/chores");
  assert.deepEqual([status, text.includes("Feed the cat")], [200, true], text);
});
