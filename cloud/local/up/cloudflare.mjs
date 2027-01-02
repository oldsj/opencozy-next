// A made-up Cloudflare account for the test of first/up.mjs: as much of its API, Access, wrangler and cloudflared as the script
// uses, and behind them the real Worker with exactly the settings and keys that the script sent.
import assert from "node:assert/strict";
import { chmodSync, mkdirSync, readdirSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createServer as createHttp2 } from "node:http2";
import { dirname, join } from "node:path";
import { createTestHarness } from "wrangler";
import { gather } from "../../first/prepare.mjs";
import { closed } from "../build.mjs";
import { loginPage, team, token } from "../outside/access.mjs";
import * as apple from "../outside/apple.mjs";
import { temporary } from "../temp.mjs";
import "../world.mjs"; // whatever the Worker asks outside ends there

const cloud = join(import.meta.dirname, "../..");
export const HOST = "cozy.example.test";
export const OTHER = "kettle.other.test"; // where it moves to
export const KEY = `cfat_${"k".repeat(40)}`;
export const ACCOUNT = "0123456789abcdef0123456789abcdef";
const SUBDOMAIN = "made-up-sub";
const OPERATOR = `opencozy-operator.${SUBDOMAIN}.workers.dev`;

/** A new account and the prepared folder. `change` is what Cloudflare makes of a rule that it is sent. */
export async function account({ change = (rule) => rule, rules = [] } = {}) {
  const at = temporary("first");
  const [folder, bin, temp] = ["home/opencozy-first", "bin", "temp"].map((name) => join(at, name));
  const pages = join(at, "pages");
  for (const one of [bin, temp, join(pages, "assets")]) mkdirSync(one, { recursive: true });
  writeFileSync(join(pages, "index.html"), '<!doctype html><script type="module" src="/assets/index-Ab_1.js"></script>');
  writeFileSync(join(pages, "assets/index-Ab_1.js"), "// a script\n");
  await gather(folder, { commit: "c0ffee".repeat(7).slice(0, 40), pages, worker: join(cloud, dirname(closed)) });

  const of = {
    at, folder, temp, change, rules: [...rules],
    /** What a key may not do: a part of a path at the API. */
    refused: undefined,
    /** What goes wrong next: a function that is asked about each request or command, and says so by answering. */
    fails: () => undefined,
    zone: "pending", org: { name: "Made up", auth_domain: `${team}.cloudflareaccess.com`, session_duration: "24h" },
    logins: [{ id: "one-time-pin", type: "onetimepin" }],
    app: undefined, operator: undefined, secrets: {}, domains: [], bucket: undefined, lock: [],
    clipboard: "", commands: [], opened: [], signedIn: [], as: undefined, familyFiles: [],
  };
  let ids = 0;

  // --- The Worker, really running ---
  let harness, started;
  /** Starts it with what was sent. Once the operator has been there, a family may be too, so it goes on as it is. */
  const running = async () => {
    const now = JSON.stringify([of.app, of.secrets, of.operator?.secrets]);
    if (started === now || (harness && of.kept)) return harness;
    await harness?.close();
    started = now;
    of.kept = Boolean(of.operator);
    harness = createTestHarness({
      root: cloud,
      workers: [
        { config: of.app, secrets: of.secrets },
        ...(of.operator ? [{ config: { ...of.operator.config, main: join(cloud, "operator/worker.js"), vars: of.operator.vars }, secrets: of.operator.secrets }] : []),
      ],
    });
    await harness.listen();
    return harness;
  };
  of.close = async () => { await harness?.close(); outside.close(); outside.closeAllConnections(); pushes.close(); };

  const rule = (place) => of.rules.find(({ domain, destinations }) => domain === place || destinations?.some(({ uri }) => uri === place));
  const leads = (host) => of.domains.some(({ hostname }) => hostname === host);
  /** Somebody opens a page in the browser. At /signin they sign in at Access as `of.as`. */
  const open = async (url) => {
    of.opened.push(url);
    const { host, pathname } = new URL(url);
    if (pathname !== "/signin" || !leads(host)) return;
    const { aud } = rule(`${host}/signin`);
    const answer = await (await running()).fetch(url, { redirect: "manual", headers: { "Cf-Access-Jwt-Assertion": token(of.as, { claims: { aud: [aud] } }) } });
    of.signedIn.push(answer.headers.get("Location"));
  };

  // --- Its API ---
  const api = async (method, path, body) => {
    const ok = (result) => Response.json({ success: true, errors: [], result });
    const no = (status, code, message) => Response.json({ success: false, errors: [{ code, message }], result: null }, { status });
    if (of.refused && path.includes(of.refused)) return no(403, 10000, "Authentication error");
    if (path.startsWith("/zones?")) return ok([{ id: "zone", name: "example.test", status: of.zone }, { id: "zone-2", name: "other.test", status: "active" }]);
    if (/^\/zones\/zone(-2)?\/workers\/routes$/.test(path)) return ok([]);
    const [, what] = /^\/accounts\/0123456789abcdef0123456789abcdef\/([^?]+)/.exec(path);
    const asked = `${method} ${what}`;
    const id = what.split("/").at(-1);
    switch (asked) {
      case "GET workers/subdomain": return ok({ subdomain: SUBDOMAIN });
      case "GET workers/scripts": return ok(of.app ? [{ id: "opencozy" }] : []);
      case "GET workers/scripts/opencozy/settings":
        if (!of.app) return no(404, 10007, "This Worker does not exist on your account.");
        return ok({ bindings: [...Object.entries(of.app.vars).map(([name, text]) => ({ type: "plain_text", name, text })), ...Object.keys(of.secrets).map((name) => ({ type: "secret_text", name }))] });
      case "GET workers/scripts/opencozy/subdomain": return ok({ enabled: of.app.workers_dev, previews_enabled: of.app.preview_urls });
      case "DELETE workers/scripts/opencozy": of.app = undefined; of.secrets = {}; return ok(null);
      case "GET workers/domains": return ok(of.domains);
      case "PUT workers/domains": of.domains.push({ id: `domain-${++ids}`, ...body }); return ok(of.domains.at(-1));
      case `DELETE workers/domains/${id}`: of.domains = of.domains.filter((one) => one.id !== id); return ok(null);
      case "GET r2/buckets": return ok({ buckets: [] });
      case "POST r2/buckets": of.bucket = body.name; return ok(body);
      case "GET r2/buckets/opencozy-backups": return of.bucket ? ok({ name: of.bucket }) : no(404, 10006, "The specified bucket does not exist.");
      case "GET r2/buckets/opencozy-backups/lock": return ok({ rules: of.lock });
      case "PUT r2/buckets/opencozy-backups/lock": of.lock = body.rules; return ok({});
      case "GET r2/buckets/opencozy-backups/domains/managed": return ok({ enabled: false });
      case "GET access/organizations": return ok(of.org);
      case "PATCH access/organizations": of.org = { ...of.org, ...body }; return ok(of.org);
      case "GET access/identity_providers": return ok(of.logins);
      case "POST access/identity_providers": of.logins.push({ ...body, id: "google" }); return ok({ id: "google" });
      case "DELETE access/identity_providers/google": of.logins.pop(); return ok(null);
      case "GET access/apps": return ok(of.rules);
      case "POST access/apps": {
        const made = { ...body, id: `rule-${++ids}`, aud: `audience-${ids}` };
        of.rules.push(made);
        return ok(made);
      }
      default: {
        const at = of.rules.findIndex((one) => one.id === id);
        if (at < 0) return no(404, 1, `The stand-in doesn't know ${asked}`);
        if (method === "PUT") of.rules[at] = { ...body, id, aud: of.rules[at].aud };
        if (method === "DELETE") of.rules.splice(at, 1);
        return ok(of.change(structuredClone(of.rules[at] ?? {})));
      }
    }
  };

  // --- What is outside ---
  const visit = async (url, method, headers, body) => {
    const { host, pathname, search } = new URL(url);
    if (host === "api.cloudflare.com") {
      assert.equal(headers.authorization, `Bearer ${KEY}`);
      return api(method, pathname.slice("/client/v4".length) + search, body && JSON.parse(body));
    }
    assert.ok(!JSON.stringify(headers).includes(KEY), "the key went somewhere else");
    const { "x-url": _, host: __, connection: ___, "content-length": ____, "transfer-encoding": _____, ...own } = headers;
    const send = { method, headers: own, redirect: "manual", ...(body && { body }) };
    if (leads(host)) {
      return pathname.startsWith("/signin") && rule(`${host}/signin`) ? loginPage() : (await running()).fetch(url, send);
    }
    if (host === OPERATOR && of.operator) {
      const shown = own["cf-access-token"];
      if (rule(OPERATOR) && !shown) return loginPage();
      if (body?.startsWith('{"Make"')) of.familyFiles.push(...readdirSync(temp, { recursive: true }).filter((file) => file.endsWith("family.json")).map((file) => statSync(join(temp, file)).mode & 0o777));
      delete own["cf-access-token"];
      return (await running()).getWorker("opencozy-operator").fetch(url, { ...send, headers: { ...own, "Cf-Access-Jwt-Assertion": shown } });
    }
    return new Response("There is nothing here yet", { status: 404 });
  };

  const command = async (name, { args, env, cwd, input, config }) => {
    of.commands.push({ name, args, env });
    if (name === "wrangler" || name === "npm") assert.ok(!Object.keys(env).some((one) => /^npm_config_/i.test(one)), "npm's settings went along");
    if (name === "pbcopy") of.clipboard = input;
    if (name === "open") await open(args[0]);
    if (name === "cloudflared" && args[1] === "token") return { out: token(rule(OPERATOR).policies[0].include[0].email.email, { claims: { aud: [rule(OPERATOR).aud] } }) };
    if (name === "npm") {
      mkdirSync(join(cwd, "node_modules/.bin"), { recursive: true });
      for (const [from, to] of [[join(bin, "wrangler"), ".bin/wrangler"], [join(cloud, "node_modules/jose"), "jose"]]) try { symlinkSync(from, join(cwd, "node_modules", to)); } catch { /* it is there */ }
    }
    if (name === "wrangler") {
      assert.deepEqual([env.CLOUDFLARE_API_TOKEN, env.CLOUDFLARE_ACCOUNT_ID], [KEY, ACCOUNT]);
      const operator = args.some((arg) => arg.endsWith("operator/wrangler.jsonc"));
      if (args[0] === "delete") {
        if (!of.operator) return { status: 1, error: "This Worker does not exist on your account. [code: 10007]" };
        of.operator = undefined;
      } else if (args[0] === "secret") {
        Object.assign(operator ? of.operator.secrets : of.secrets, JSON.parse(input));
      } else if (operator) {
        const { experimental_readRawConfig } = await import("wrangler");
        const [, until] = /^UNTIL:(\d+)$/.exec(args[args.indexOf("--var") + 1]);
        of.operator = { config: experimental_readRawConfig({ config: join(cloud, "operator/wrangler.jsonc") }).rawConfig, vars: { UNTIL: Number(until) }, secrets: {} };
        return { report: `{"targets":["https://${OPERATOR}"]}` };
      } else of.app = JSON.parse(config);
    }
    return {};
  };

  const outside = createServer(async (request, response) => {
    const body = (await request.setEncoding("utf8").toArray()).join("");
    const { "x-command": name, "x-url": url } = request.headers;
    try {
      const asked = name ? JSON.parse(body) : { url, method: request.method, body };
      const failed = of.fails(name, asked);
      const answer = failed?.before ?? (name ? Response.json(await command(name, asked)) : await visit(url, request.method, request.headers, body));
      const last = failed?.after ?? answer;
      response.writeHead(last.status, Object.fromEntries(last.headers)).end(Buffer.from(await last.arrayBuffer()));
    } catch (error) {
      of.broken ??= error;
      if (process.env.SHOW) console.error(error);
      response.writeHead(400).end("{}");
    }
  });
  await new Promise((done) => outside.listen(0, "127.0.0.1", done));

  const pushes = createHttp2((request, response) => {
    let body = "";
    request.on("data", (more) => { body += more; }).on("end", async () => {
      const path = request.url;
      const headers = Object.fromEntries(Object.entries(request.headers).filter(([name]) => !name.startsWith(":")));
      const answer = await apple.answer(new Request(`https://api.sandbox.push.apple.com${path}`, { method: "POST", headers, body }));
      // Apple's stand-in takes any device. This one doesn't exist.
      if (answer.status === 200) response.writeHead(400).end('{"reason":"BadDeviceToken"}');
      else response.writeHead(answer.status).end(await answer.text());
    });
  });
  await new Promise((done) => pushes.listen(0, "127.0.0.1", done));

  for (const name of ["wrangler", "cloudflared", "npm", "pbcopy", "open"]) {
    writeFileSync(join(bin, name), `#!/bin/sh\nexec "${process.execPath}" "${join(import.meta.dirname, "command.mjs")}" ${name} "$@"\n`);
    chmodSync(join(bin, name), 0o755);
  }
  of.env = {
    PATH: `${bin}:/usr/bin:/bin`, HOME: at, TMPDIR: temp, npm_config_registry: "https://registry.example.test",
    STAND_IN: `http://127.0.0.1:${outside.address().port}/`, STAND_IN_APPLE: `http://127.0.0.1:${pushes.address().port}`,
  };
  return of;
}
