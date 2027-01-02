// The world around the Worker, on this machine only. The families are made up, and whatever the Worker asks
// outside ends here: each file in outside/ plays one service.
import { copyFileSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { createHash, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { createTestHarness, experimental_readRawConfig } from "wrangler";
import * as access from "./outside/access.mjs";
import * as ai from "./outside/ai.mjs";
import * as apple from "./outside/apple.mjs";
import * as google from "./outside/google.mjs";
import { signed } from "../operator/signed.js";
import { address } from "./things/displays.mjs";
import { temporary } from "./temp.mjs";

export { claudeToken, token } from "./outside/access.mjs";

// Wrangler would look up where this machine is and keep the answer in a file. Nothing here needs it.
process.env.CLOUDFLARE_CF_FETCH_ENABLED = "false";

const root = fileURLToPath(new URL("..", import.meta.url));
export const shipped = experimental_readRawConfig({ config: `${root}wrangler.jsonc` }).rawConfig;
export const SITE = "https://opencozy.example.test";

/** The services outside. A new file in that folder is all it takes: `address`, one or a list, and `answer` for a Request. */
const outside = () => {
  const folder = new URL("outside/", import.meta.url);
  return Promise.all(readdirSync(folder).map((file) => import(new URL(file, folder))));
};
/** The real one. The one that replaces it goes only to those services. */
export const reach = globalThis.fetch;
globalThis.fetch = async (url, { method, headers, body } = {}) => {
  // By name: the harness hands over a Request of its own, and `...` copies nothing from one.
  const asked = new Request(url, { method, headers, body, duplex: "half" });
  const service = (await outside()).find(({ address }) => [address].flat().some((one) => asked.url.startsWith(`${one}/`)));
  if (!service) throw new Error("Nothing here reaches the outside");
  return service.answer(asked);
};

/** What the app that asks for a code sends, and keeps the text behind it. */
export const challenge = (verifier) => createHash("sha256").update(verifier).digest("base64url");

/** A page and a script in place of the web app's, with its real headers. */
export function page() {
  const folder = temporary("page");
  mkdirSync(join(folder, "assets"));
  writeFileSync(join(folder, "index.html"), "<!doctype html><title>A page</title>");
  for (const script of ["assets/app.js", "sw.js"]) writeFileSync(join(folder, script), "// a script\n");
  copyFileSync(`${root}../web/public/_headers`, join(folder, "_headers"));
  return folder;
}

/** The Worker for this machine: the same code, and what only a machine with made-up families may do. */
export const here = {
  config: {
    ...shipped,
    main: "crates/worker/build-local/index.js",
    vars: { HOST: new URL(SITE).host, ACCESS_TEAM: access.team, ACCESS_AUDIENCE: access.audience, ACCESS_CLAUDE_AUDIENCE: access.claudeAudience, ...ai.vars, ...apple.vars, ...google.vars },
  },
  secrets: { ADDRESS_KEY: randomBytes(32).toString("hex"), SEAL_KEY: randomBytes(32).toString("base64"), OBJECT_KEY: randomBytes(32).toString("base64"), APNS_KEY: apple.key, GOOGLE_CLIENT_SECRET: google.secret },
};

/** Whether the process at the other end was gone. Any answer, also a bad one, is something else. */
const cutOff = (error) => ["ECONNRESET", "ECONNREFUSED", "UND_ERR_SOCKET"].includes(error?.cause?.code);

/** Starts a Worker that `npm run build` has built. `site` is where a browser finds it. `beside` are other Workers.
 * With a `server` it starts none and asks that one. */
export async function start({ config, secrets, site = SITE, beside = [], server } = here) {
  const { build: _, ...built } = config;
  const direct = {
    name: "direct",
    main: "local/direct.mjs",
    compatibility_date: config.compatibility_date,
    durable_objects: { bindings: config.durable_objects.bindings.map((one) => ({ ...one, script_name: config.name })) },
  };
  server ??= createTestHarness({
    root,
    workers: [{ config: { ...built, assets: { ...built.assets, directory: page() } }, secrets }, { config: direct }, ...beside],
  });
  const { url } = await server.listen();
  const world = { server, url, close: () => server.close(), log: () => server.getLogs().map((line) => line.message) };

  /** Sends this to an object itself, past the Worker. Only a program that holds the binding can. */
  world.direct = (binding, name, options) =>
    // Not with `getEnv`: its `getByName` stops all of Node until the runtime answers, and the runtime can be
    // waiting for Node to read its log. Then both wait forever.
    server.getWorker("direct").fetch(`https://direct/${binding}/${encodeURIComponent(name)}`, { signal: AbortSignal.timeout(20_000), ...options });

  const ids = new Map();
  /** The ID that Cloudflare makes from an object's name, always the same one. */
  world.id = async (binding, name) => {
    const object = `${binding}/${name}`;
    if (!ids.has(object)) ids.set(object, await (await world.direct(binding, name)).text());
    return ids.get(object);
  };

  /** Asks an object itself, signed as the app signs its calls. */
  world.object = async (binding, name, call, file) => {
    const text = JSON.stringify(call);
    const headers = { "X-Signed": await signed(secrets.OBJECT_KEY, binding, await world.id(binding, name), text) };
    if (file !== undefined) headers["X-Call"] = Buffer.from(text).toString("base64url");
    const answer = await world.direct(binding, name, { method: "POST", headers, body: file ?? text });
    if (!answer.ok) throw new Error(`${binding} answered ${answer.status}`);
    return answer.json();
  };

  /** One request, as a browser or a program sends it. A redirect isn't followed. */
  world.send = async (method, path, { headers, body, key = crypto.randomUUID(), patience = 20_000 } = {}) => {
    const answer = await server.fetch(`${site}${path}`, {
      method,
      redirect: "manual",
      signal: AbortSignal.timeout(patience),
      headers: {
        "CF-Connecting-IP": address(), // a network of its own, because one can't ask without end (`limit.rs`)
        ...(method !== "GET" && { "Idempotency-Key": key }),
        ...(body !== undefined && { "Content-Type": "application/json" }),
        ...headers,
      },
      ...(body !== undefined && { body: typeof body === "string" ? body : JSON.stringify(body) }),
    });
    const text = await answer.text();
    return { status: answer.status, headers: answer.headers, text, body: text.startsWith("{") || text.startsWith("[") ? JSON.parse(text) : text };
  };

  /** Opens live updates, or the line of the house. `first` is what it said on opening, `heard` what it said since the last time, `end` how it ended. */
  world.listen = async (headers, path = "/live") => {
    const answer = await server.fetch(`${site}/api${path}`, { headers: { Upgrade: "websocket", ...headers } });
    const { status, webSocket } = answer;
    if (status !== 101) throw new Error(`${path}: ${status} ${(await answer.json()).error.code}`);
    const socket = { said: [], closed: undefined, send: (text) => webSocket.send(text), close: () => webSocket.close() };
    const until = async (done) => {
      for (const end = Date.now() + 5_000; !done(); await wait(5)) if (Date.now() > end) throw new Error("nothing came");
    };
    let pongs = 0;
    webSocket.addEventListener("message", ({ data }) => (data === "pong" ? pongs++ : socket.said.push(JSON.parse(data))));
    webSocket.addEventListener("close", ({ code }) => (socket.closed = code));
    webSocket.accept();
    socket.heard = async () => {
      const before = pongs;
      webSocket.send("ping"); // whatever was sent before the pong has arrived with it
      await until(() => pongs > before || socket.closed !== undefined);
      if (pongs === before) throw new Error(`closed: ${socket.closed}`);
      return socket.said.splice(0);
    };
    socket.end = () => until(() => socket.closed !== undefined).then(() => socket.closed);
    socket.first = await socket.heard(); // as the wall does. On a socket that never pinged, this runtime ends a close only after ten seconds
    return socket;
  };

  /** Goes to `/signin` with this token from Access, from a network of its own: one can't try this often. */
  world.signIn = (signed, { path = "/signin", cookie, network = address() } = {}) =>
    world.send("GET", path, { headers: { "CF-Connecting-IP": network, ...(signed && { "Cf-Access-Jwt-Assertion": signed }), ...(cookie && { Cookie: cookie }) } });

  /** One message of the protocol from a parent's own Claude, as it comes on from Access with this token. */
  world.claude = (signed, method, params, { headers, ...more } = {}) =>
    world.send("POST", "/mcp", { body: { jsonrpc: "2.0", id: 1, method, params }, ...more, headers: { ...(signed && { "Cf-Access-Jwt-Assertion": signed }), ...headers } });

  /** Waits for the runtime, which starts again by itself after a crash. What was asked just then may never be answered. */
  world.back = async () => {
    for (const end = Date.now() + 20_000; ; await wait(20)) {
      const { status } = await world.send("GET", "/api/nothing", { patience: 1_000 }).catch((error) => {
        if (error.name !== "TimeoutError" && !cutOff(error)) throw error;
        return {};
      });
      if (status === 404) return;
      if (Date.now() > end) throw new Error("the runtime didn't come back");
    }
  };

  world.family = (settings) => family(world, settings);
  return world;
}

/** Does this with all of them, some at a time. With 24 the runtime had 600 connections open, and a Mac lost some. */
export async function each(all, work) {
  const left = [...all];
  const some = async () => {
    while (left.length > 0) await work(left.shift());
  };
  await Promise.all(Array.from({ length: 8 }, some));
}

const day = (offset, zone) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("en-CA", { timeZone: zone });

/** A made-up family with a household of its own, and callers of every kind for it. */
async function family(world, { name, adults, children, zone = "America/New_York", firstDay = day(-30, zone), started = true }) {
  const home = { store: crypto.randomUUID(), name, today: (offset = 0) => day(offset, zone) };
  const local = (call) => world.object("HOUSEHOLD", home.store, { Local: call });
  const made = await local({ Make: { store: home.store, name, zone, first_day: firstDay, started, adults, children } });
  Object.assign(home, made);
  let passed = 0;
  /** So many seconds go by in this household. */
  home.pass = (seconds) => {
    passed += seconds;
    return local({ Pass: seconds });
  };
  home.removeAdult = (id) => local({ RemoveAdult: id });
  /** The household goes to sleep and forgets what is in memory. Its sockets stay open. */
  home.sleep = () => world.server.getWorker().evictDurableObject("HOUSEHOLD", { name: home.store, webSockets: "hibernate" });
  /** Ends the runtime in the middle of a change and waits for the new one, which knows only what was stored. */
  home.crash = async () => {
    const error = await local("Crash").catch((error) => error);
    if (!cutOff(error)) throw new Error("the runtime didn't end", { cause: error });
    await world.back();
  };
  home.seal = (purpose, place, text) => local({ Seal: { purpose, place, text, open: false } });
  home.open = (purpose, place, text) => local({ Seal: { purpose, place, text, open: true } });
  home.rows = (sql) => local({ Rows: sql });
  /** What a tool tells the Claude of the first parent, or of the one with this address: an object, or why not as a text. */
  home.claude = async (name, args = {}, email = adults[0][1]) => {
    const { status, body, text } = await world.claude(access.claudeToken(email), "tools/call", { name, arguments: args });
    if (status !== 200 || !body.result) throw new Error(`${name}: ${status} ${text}`);
    const [{ text: told }] = body.result.content;
    return body.result.isError ? told : JSON.parse(told);
  };
  /** Everything the family has, without what a refused request may write. */
  home.everything = async () => {
    const all = {};
    const names = await home.rows("SELECT json_quote(name) AS json FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\'");
    for (const name of names.filter((name) => !["sqlite_sequence", "nonce", "command", "job", "wall_network"].includes(name))) {
      const columns = await home.rows(`SELECT json_quote(name) AS json FROM pragma_table_info('${name}')`);
      all[name] = await home.rows(`SELECT json_array(${columns.filter((column) => column !== "used").join(", ")}) AS json FROM ${name}`);
    }
    return all;
  };

  /** Somebody who can call: `as("phone")`, `as("display", { children: [id] })`. */
  home.as = async (kind, { adult = made.adults[0], children = null, device, scopes = [], label = "Made up" } = {}) => {
    if (kind === "device-web") device ??= (await home.as("device", { children, label })).id;
    const key = kind === "device" ? generateKeyPairSync("ec", { namedCurve: "P-256" }) : undefined;
    const [id, secret] = await local({
      Issue: {
        kind,
        adult: ["adult", "phone"].includes(kind) ? adult : null,
        device: device ?? null,
        children: ["device", "device-web"].includes(kind) ? (children ?? [made.children[0]]) : children,
        scopes: kind === "display" ? scopes.filter((scope) => !scope.includes(":")) : scopes, // the others are for programs
        name: label,
        public_key: key ? point(key.publicKey) : null,
      },
    });
    return caller(world, { id, kind, secret, key: key?.privateKey, clock: () => Math.floor(Date.now() / 1000) + passed });
  };
  return home;
}

const COOKIES = { adult: "__Host-session", display: "__Host-display", "device-web": "__Host-device" };

/** A client that shows the same thing with each request, always from the same network. */
export function caller(world, { id, kind, secret, key, clock }) {
  const network = { "CF-Connecting-IP": address() };
  const shows = (method, path, body) => {
    if (kind === "device") return { ...network, ...signature(id, key, method, path, body, { timestamp: clock() }) };
    return { ...network, ...(COOKIES[kind] ? { Cookie: `${COOKIES[kind]}=${secret}` } : { Authorization: `Bearer ${secret}` }) };
  };
  const send = (method, path, body, { headers, ...more } = {}) => {
    const text = body === undefined || typeof body === "string" ? body : JSON.stringify(body);
    return world.send(method, `/api${path}`, { ...more, body: text, headers: { ...shows(method, `/api${path}`, text), ...headers } });
  };
  /** What a POST made. */
  const made = async (path, body) => {
    const answer = await send("POST", path, body);
    if (answer.status !== 201) throw new Error(`${path}: ${answer.text}`);
    return answer.body;
  };
  const cookie = COOKIES[kind] && `${COOKIES[kind]}=${secret}`;
  const listen = (path = "/live") => world.listen({ ...(COOKIES[kind] && { Origin: SITE }), ...shows("GET", `/api${path}`) }, path);
  return { id, kind, secret, cookie, key, send, made, listen, get: (path) => send("GET", path), post: (path, body = {}, more) => send("POST", path, body, more) };
}

/** An uncompressed point: a key as the household keeps it. */
export function point(publicKey) {
  const { x, y } = publicKey.export({ format: "jwk" });
  return Buffer.concat([Buffer.of(4), Buffer.from(x, "base64url"), Buffer.from(y, "base64url")]).toString("base64url");
}

/** The headers of a signed request, as the kid app makes them. */
export function signature(device, key, method, path, body = "", { timestamp = Math.floor(Date.now() / 1000), nonce = randomBytes(16).toString("base64url") } = {}) {
  const hash = createHash("sha256").update(body).digest("hex");
  const text = ["OPENCOZY-DEVICE-V1", method, path, timestamp, nonce, hash, device].join("\n");
  return {
    "X-OpenCozy-Device": device,
    "X-OpenCozy-Timestamp": String(timestamp),
    "X-OpenCozy-Nonce": nonce,
    "X-OpenCozy-Signature": sign("sha256", Buffer.from(text), { key, dsaEncoding: "ieee-p1363" }).toString("base64url"),
  };
}
