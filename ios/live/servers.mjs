// The servers for a live run of the iOS app, on this machine only, with a made-up family.
//
//   node ios/live/servers.mjs <folder with cert.pem and key.pem> [--real]
//
// Two addresses, https://localhost:<port>, one for the old server and one for the new. Behind each is a
// stand-in, or for the new one with `--real` the server of `cloud/`, started here as its tests start it. In
// front of each is a door that can answer with somebody else's page instead (a proxy's 502, a sign-in wall's
// 401 or 403, a redirect, a dropped connection), which is how a real error page reaches an iPad.
//
// https, because WebKit is to keep the servers' `__Host-` cookies. The app tests drive all of it over
// a control address, which is in the file `control` of the folder once all is ready.
import { createHash, createPublicKey, randomBytes, randomUUID, verify } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import http from "node:http";
import https from "node:https";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";

const [folder, option] = process.argv.slice(2);
if (![undefined, "--real"].includes(option)) throw new Error(`What is ${option}?`);
const tls = { cert: readFileSync(join(folder, "cert.pem")), key: readFileSync(join(folder, "key.pem")) };

const sha = (text) => createHash("sha256").update(text).digest("hex");
const iso = (ms = Date.now()) => new Date(ms).toISOString();
const json = (status, body, headers = {}) => ({ status, body: body === undefined ? "" : JSON.stringify(body), headers: { "Content-Type": "application/json", ...headers } });

/** The app's signature, raw r||s, by an uncompressed P-256 point in base64. */
function signed(publicKey, text, signature) {
  const point = Buffer.from(publicKey, "base64");
  if (point.length !== 65 || !/^[\w-]{86}$/.test(signature ?? "")) return false;
  const jwk = { kty: "EC", crv: "P-256", x: point.subarray(1, 33).toString("base64url"), y: point.subarray(33).toString("base64url") };
  return verify("sha256", Buffer.from(text), { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" }, Buffer.from(signature, "base64url"));
}

/** What both stand-ins have in common: one child, one iPad, its time, and who may ask. */
class StandIn {
  child = { id: randomUUID(), name: "Robin", color: "sky" };
  household = { id: randomUUID(), name: "Maple House" };
  offers = new Set();
  links = new Set();
  webSessions = new Set();
  nonces = new Set();
  until = null; // when the running window ends, in ms
  ending = null; // the window a parent ended early
  confirmed = [];
  started = false;
  banked = 0; // seconds

  minutes(minutes) {
    this.until = minutes === null ? null : Date.now() + minutes * 60_000;
    this.window = minutes === null ? null : randomUUID();
    this.ending = null;
  }
  /** A parent ends the time that is running. */
  end() {
    this.ending = { window: this.window, until: iso(this.until), refundSeconds: Math.floor((this.until - Date.now()) / 1000) };
    this.until = null;
    this.confirmed = [];
  }
  /** The iPad says that it is locked, and what was left goes into the bank, once. */
  locked(window) {
    if (this.ending?.window === window) {
      this.banked += this.ending.refundSeconds;
      this.ending = null;
    }
    this.confirmed.push(window);
  }
  remove() {
    this.device = undefined;
  }
  start(started) {
    this.started = started;
  }
  refuse(refuses) {
    this.refuses = refuses;
  }
  offer() {
    const code = Array.from(randomBytes(8), (byte) => "ABCDEFGHJKMNPQRSTVWXYZ23456789"[byte % 30]).join("");
    this.offers.add(code);
    return code;
  }
  unlockedUntil() {
    return this.until > Date.now() ? iso(this.until) : undefined;
  }
  /** Redeems an offer. The proof first, so nobody uses one up with a key they don't hold. */
  redeem(ask, name) {
    const proven = signed(ask.publicKey, ["OPENCOZY-PAIR-V1", ask.code, ask.publicKey].join("\n"), ask.proof);
    if (!proven || !this.offers.delete(ask.code.toUpperCase().replace(/[^A-Z0-9]/g, ""))) return false;
    this.device = { id: randomUUID(), key: ask.publicKey, name, at: iso() };
    return true;
  }
  /** Whether the paired iPad signed this request, just now and only once. */
  isDevice({ method, url, headers, body }) {
    const [id, at, nonce, signature] = ["device", "timestamp", "nonce", "signature"].map((name) => headers[`x-opencozy-${name}`]);
    if (!this.device || this.refuses || id !== this.device.id || Math.abs(Date.now() / 1000 - Number(at)) > 60 || this.nonces.has(nonce)) return false;
    if (!signed(this.device.key, ["OPENCOZY-DEVICE-V1", method, url, at, nonce, sha(body), id].join("\n"), signature)) return false;
    this.nonces.add(nonce);
    return true;
  }
  link(origin) {
    const token = randomBytes(32).toString("base64url");
    this.links.add(token);
    return { url: `${origin}/device/session?token=${token}`, expiresAt: iso(Date.now() + 60_000) };
  }
  /** The pages of the child's web view: the one-time link, and one that says whether the cookie came along. */
  page({ url, headers }, cookie) {
    const { pathname, searchParams } = new URL(url, "https://localhost");
    if (pathname === "/device/session") {
      if (!this.links.delete(searchParams.get("token"))) return { status: 303, body: "", headers: { Location: "/device/expired" } };
      const secret = randomBytes(32).toString("base64url");
      this.webSessions.add(secret);
      return { status: 303, body: "", headers: { Location: "/kid", "Set-Cookie": `${cookie}=${secret}; Path=/; Max-Age=86400; HttpOnly; Secure; SameSite=Lax` } };
    }
    const secret = new RegExp(`(?:^|; )${cookie}=([\\w-]+)`).exec(headers.cookie ?? "")?.[1];
    const title = pathname === "/kid" ? (this.webSessions.has(secret) ? "Robin's page" : "Signed out") : pathname;
    return { status: 200, body: `<!doctype html><title>${title}</title><p>${title}</p>`, headers: { "Content-Type": "text/html" } };
  }
}

/** The earlier app, as far as its iPad app knows it: its paths, its shapes, its errors. */
class Old extends StandIn {
  answer(ask, origin) {
    const { pathname, searchParams } = new URL(ask.url, origin);
    if (!pathname.startsWith("/api/")) return this.page(ask, "__Host-opencozy-device");
    const refused = json(401, { error: "Unauthorized." });
    const about = () => ({
      device: { id: this.device.id, name: this.device.name, platform: "ios", childId: this.child.id, childName: this.child.name, pairedAt: this.device.at, lastSeenAt: null, revokedAt: null },
      household: this.household, scopes: ["screen-time:read"], serverTime: iso(),
    });
    switch (`${ask.method} ${pathname}`) {
      case "POST /api/v1/devices/pair":
        return this.redeem(ask.json, ask.json.deviceName) ? json(201, about()) : json(409, { error: "This pairing is no longer available." });
      case "GET /api/v1/device":
        return this.isDevice(ask) ? json(200, about()) : refused;
      case "GET /api/v1/screen-time": {
        if (!this.isDevice(ask)) return refused;
        if (searchParams.get("target") !== "personal") return json(400, { error: "Unknown target." });
        const until = this.unlockedUntil() ?? null;
        const mine = { childId: this.child.id, target: "personal", activeGrants: [], unlockedUntil: until, secondsRemaining: 0, allowedHours: null, timeRequest: null };
        // Another child's time, which must never open this one's iPad.
        return json(200, { serverTime: iso(), children: [{ ...mine, childId: randomUUID(), unlockedUntil: "2099-01-01T00:00:00.000Z" }, mine], webFilter: { gamePortals: [], games: [] } });
      }
      case "POST /api/v1/device/web-session":
        return this.isDevice(ask) ? json(201, this.link(origin)) : refused;
      case "PUT /api/v1/device/push-token":
        return this.isDevice(ask) ? json(200, {}) : refused;
      default:
        // It says this for every path it doesn't know, `/api/started` and `/api/device/pair` too.
        return { status: 404, body: "<!doctype html><title>404</title>", headers: { "Content-Type": "text/html" } };
    }
  }
}

/** The new server, from the contract in `api/src`. */
class New extends StandIn {
  answer(ask, origin) {
    const { pathname } = new URL(ask.url, origin);
    if (!pathname.startsWith("/api/")) return this.page(ask, "__Host-device");
    const error = (status, code) => json(status, { error: { code, message: "Said by OpenCozy." } });
    const refused = error(401, "unauthorized");
    const about = () => ({
      device: { id: this.device.id, name: this.device.name, platform: "ios", child: this.child, pairedAt: this.device.at },
      household: { ...this.household, timeZone: "America/New_York", lockMessage: "Chores first!" }, serverTime: iso(),
    });
    const line = `${ask.method} ${pathname}`;
    if (line === "POST /api/device/pair") return this.redeem(ask.json, ask.json.name) ? json(201, about()) : error(409, "pairing_unavailable");
    if (line === "GET /api/started") return this.device && ask.headers["x-opencozy-device"] === this.device.id ? json(200, { started: this.started }) : refused;
    if (!this.isDevice(ask)) return refused;
    if (!this.started) return error(409, "not_started");
    switch (line) {
      case "GET /api/device":
        return json(200, about());
      case `GET /api/children/${this.child.id}/screen-time`: {
        const until = this.unlockedUntil();
        const windows = until ? [{ id: this.window, startsAt: iso(), endsAt: until }] : [];
        return json(200, { serverTime: iso(), childId: this.child.id, bankedSeconds: this.banked, ...(until && { unlockedUntil: until }), ...(this.ending && { ending: this.ending }), windows, credits: [], webFilter: { gamePortals: [], games: [] } });
      }
      case "POST /api/device/screen-time/locked":
        if (!ask.headers["idempotency-key"]) return error(400, "idempotency_key_required");
        this.locked(ask.json.window);
        return { status: 204, body: "", headers: {} };
      case "POST /api/device/web-session":
        return json(201, this.link(""));
      default:
        return error(404, "not_found");
    }
  }
}

/** The real new server with a made-up family, and what a parent and the operator do there. */
class Real {
  confirmed = [];

  /** It has to know the address that the app uses, so it starts after the door in front of it. */
  async open(origin) {
    const { here, start } = await import("../../cloud/local/world.mjs");
    const vars = { ...here.config.vars, HOST: new URL(origin).host };
    this.world = await start({ ...here, config: { ...here.config, vars }, site: origin });
    this.home = await this.world.family({ name: "Maple House", adults: [["Olive", "olive@example.test"]], children: ["Robin"], started: false });
    [this.robin] = this.home.children;
    this.parent = await this.home.as("adult");
  }
  answer({ method, url, headers, body, json }) {
    const { hostname: host, port } = new URL(this.world.url); // always there, whatever the path says
    return new Promise((done, failed) => {
      const onward = http.request({ host, port, path: url, method, headers }, async (answer) => {
        const { connection: _, "transfer-encoding": __, ...kept } = answer.headers;
        if (`${method} ${url}` === "POST /api/device/screen-time/locked" && answer.statusCode === 204) this.confirmed.push(json.window);
        done({ status: answer.statusCode, body: await text(answer), headers: kept });
      });
      onward.on("error", failed);
      onward.end(body);
    });
  }
  async asks(method, path, body) {
    const answer = await this.parent.send(method, path, body);
    if (answer.status >= 300) throw new Error(`${method} ${path}: ${answer.status} ${answer.text}`);
    return answer.body;
  }
  time(what, body) {
    return this.asks("POST", `/children/${this.robin}/screen-time/${what}`, body);
  }
  async offer() {
    this.parent = await this.home.as("adult"); // a pairing needs somebody who has just signed in
    return (await this.asks("POST", "/devices/pairings", { childId: this.robin })).code.replace("-", "");
  }
  minutes(minutes) {
    return minutes === null ? this.time("end", { refund: false }) : this.time("grant", { minutes, startNow: true });
  }
  async end() {
    this.confirmed = [];
    await this.time("end", { refund: true });
  }
  get banked() {
    return this.asks("GET", `/children/${this.robin}/screen-time`).then((time) => time.bankedSeconds);
  }
  async iPads() {
    return (await this.asks("GET", "/devices")).devices;
  }
  async remove() {
    for (const { id } of await this.iPads()) await this.asks("DELETE", `/devices/${id}`);
  }
  /** Away with the child and back again: until then their iPad is out. */
  async refuse(archived) {
    const { version } = await this.asks("GET", `/children/${this.robin}`);
    await this.asks("PATCH", `/children/${this.robin}`, { name: "Robin", archived, expectedVersion: version });
  }
  /** The operator's switch. The Worker remembers the last answer for a minute, for each caller by itself. */
  async start(started) {
    const iPads = started ? undefined : await this.iPads();
    await this.world.object("HOUSEHOLD", this.home.store, { Operator: { Started: started } });
    const says = async (headers) => (await this.world.send("GET", "/api/started", { headers })).body.started === started;
    const until = async (heard) => {
      for (const end = Date.now() + 70_000; !(await heard()); await wait(1000)) if (Date.now() > end) throw new Error("It isn't heard.");
    };
    await until(async () => (await this.parent.get("/started")).body.started === started);
    for (const { id } of iPads ?? (await this.iPads())) await until(() => says({ "X-OpenCozy-Device": id }));
  }
}

/** Somebody else's answers, by name. */
const PAGES = {
  "502 page": { status: 502, body: "<!DOCTYPE html><title>502 Bad gateway</title>" },
  "503 page": { status: 503, body: "<!DOCTYPE html><title>Down for maintenance</title>" },
  "401 page": { status: 401, body: "<!DOCTYPE html><title>Sign in</title>" },
  "403 page": { status: 403, body: "<!DOCTYPE html><title>Just a moment...</title>" },
  "404 page": { status: 404, body: "<!DOCTYPE html><title>Not found</title>" },
  "200 page": { status: 200, body: "<!DOCTYPE html><title>Welcome to this Wi-Fi</title>" },
  "403 json": { status: 403, body: '{"title":"Error 1020","status":403,"error_code":1020}', headers: { "Content-Type": "application/json" } },
  redirect: { status: 302, body: "", headers: { Location: "https://sign-in.example.test/" } },
  empty: { status: 403, body: "" },
  drop: null,
};

const text = async (stream) => {
  const parts = [];
  for await (const part of stream) parts.push(part);
  return Buffer.concat(parts);
};

/** An https address on this machine, with a server behind it and a door that can be shut. */
async function open(name, server) {
  const side = { name, server, instead: undefined, log: [] };
  const listener = https.createServer(tls, async (request, response) => {
    const body = await text(request);
    side.log.push(`${request.method} ${request.url.split("?")[0]}`);
    const reply = ({ status, body, headers }) => {
      for (const [name, value] of Object.entries({ "Content-Type": "text/html", ...headers })) response.setHeader(name, value);
      response.writeHead(status).end(body);
    };
    if (side.instead !== undefined) {
      const page = PAGES[side.instead];
      return page ? reply(page) : request.socket.destroy();
    }
    const ask = { method: request.method, url: request.url, headers: request.headers, body };
    try {
      ask.json = body.length > 0 ? JSON.parse(body) : {};
    } catch {
      return reply(json(400, { error: { code: "bad_request", message: "Not JSON." } }));
    }
    try {
      reply(await server.answer(ask, side.origin));
    } catch (error) {
      console.error(name, error);
      request.socket.destroy();
    }
  });
  await new Promise((done) => listener.listen(Number(process.env[`${name.toUpperCase()}_PORT`] ?? 0), "localhost", done));
  side.origin = `https://localhost:${listener.address().port}`;
  await server.open?.(side.origin);
  return side;
}

const sides = { old: await open("old", new Old()), new: await open("new", option ? new Real() : new New()) };

/** What the tests may do, as a parent would, or for `started` the operator. */
const does = {
  origin: (side) => side.origin,
  code: ({ server }) => server.offer(),
  minutes: async ({ server }, minutes) => void (await server.minutes(minutes)),
  end: ({ server }) => server.end(),
  confirmed: ({ server }) => server.confirmed,
  banked: ({ server }) => server.banked,
  started: ({ server }, started) => server.start(started),
  refuse: ({ server }, refuse) => server.refuse(refuse),
  remove: ({ server }) => server.remove(),
  instead: (side, page) => {
    if (page !== null && !(page in PAGES)) throw new Error("no such page");
    side.instead = page ?? undefined;
  },
  pages: () => Object.keys(PAGES),
  log: (side) => side.log.splice(0),
};

const control = http.createServer(async (request, response) => {
  try {
    const [, side, what] = request.url.split("/");
    if (!Object.hasOwn(sides, side) || !Object.hasOwn(does, what)) throw new Error("no such thing");
    const { value = null } = JSON.parse((await text(request)) || "{}");
    response.end(JSON.stringify({ value: (await does[what](sides[side], value)) ?? null }));
  } catch (error) {
    response.writeHead(400).end(JSON.stringify({ error: String(error) }));
  }
});
await new Promise((done) => control.listen(0, "127.0.0.1", done));
writeFileSync(join(folder, "control"), `http://127.0.0.1:${control.address().port}`);
