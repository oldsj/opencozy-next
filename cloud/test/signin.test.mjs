// Signing in, in the browser and in the iPhone app: who gets in, and who must not.
import assert from "node:assert/strict";
import { createHmac, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { after, test } from "node:test";
import { operations } from "../local/contract.mjs";
import { asked, publicKey } from "../local/outside/access.mjs";
import { address } from "../local/things/displays.mjs";
import { SITE, caller, challenge, each, here, point, start, token } from "../local/world.mjs";

const world = await start();
after(() => world.close());

const OLIVE = "olive@example.test";
const maple = await world.family({ name: "Maple House", adults: [["Olive", OLIVE], ["Ash", "ash@example.test"]], children: ["Robin"] });
await world.family({ name: "Harbor House", adults: [["Cora", "cora@example.test"]], children: ["Wren"] });

/** The session that a redirect from `/signin` sets, as a caller. */
const session = (answer) => {
  const secret = /^__Host-session=([\w-]{43}); Path=\/; Max-Age=2592000; HttpOnly; Secure; SameSite=Lax$/.exec(answer.headers.get("Set-Cookie"))?.[1];
  assert.ok(secret, `no session: ${answer.headers.get("Location")}`);
  return caller(world, { kind: "adult", secret });
};
const refused = (answer, where, why) => {
  assert.deepEqual([answer.status, answer.headers.get("Location"), answer.headers.get("Set-Cookie")], [303, where, null], why);
};

test("only a token from Access, for this app, made just now, gets in, and only once", async () => {
  const good = token(OLIVE);
  const [header, , signature] = good.split(".");
  const now = Math.floor(Date.now() / 1000);
  const other = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
  const claims = (changed) => token(OLIVE, { claims: changed });
  const hmac = token(OLIVE, { header: { alg: "HS256" } }).split(".").slice(0, 2).join(".");
  const team = "https://made-up.cloudflareaccess.com";
  const bad = {
    "no token": undefined,
    "not a token": "x.y.z",
    "signed by someone else": token(OLIVE, { key: other }),
    "a key Access doesn't have": token(OLIVE, { header: { kid: "two" } }),
    "a key nobody has": token(OLIVE, { header: { kid: "three" } }),
    "no key named": token(OLIVE, { header: { kid: undefined } }),
    "another algorithm": token(OLIVE, { header: { alg: "HS256" } }),
    "the public key as a secret": `${hmac}.${createHmac("sha256", publicKey.export({ type: "spki", format: "pem" })).update(hmac).digest("base64url")}`,
    "no signature": `${token(OLIVE, { header: { alg: "none" } }).split(".").slice(0, 2).join(".")}.`,
    "a changed signature": `${header}.${good.split(".")[1]}.${signature[0] === "A" ? "B" : "A"}${signature.slice(1)}`,
    "a good signature on other words": [header, token("cora@example.test").split(".")[1], signature].join("."),
    "for another app": token(OLIVE, { claims: { aud: ["another"] } }),
    "for this app and another": token(OLIVE, { claims: { aud: ["made-up-audience", "another"] } }),
    "for this app, but not as a list": claims({ aud: "made-up-audience" }),
    "from another team": token(OLIVE, { claims: { iss: "https://another.cloudflareaccess.com" } }),
    "from this team and another": claims({ iss: [team, "https://another.cloudflareaccess.com"] }),
    "expired": token(OLIVE, { claims: { iat: now - 60, exp: now - 30 } }),
    "made too long ago": token(OLIVE, { claims: { iat: now - 200 } }),
    "made later": token(OLIVE, { claims: { iat: now + 60 } }),
    "not good yet": claims({ nbf: now + 60 }),
    ...Object.fromEntries(["iss", "aud", "iat", "exp"].map((name) => [`without ${name}`, claims({ [name]: undefined })])),
    "nobody's": token(undefined),
    "an empty address": token(""),
  };
  for (const [why, signed] of Object.entries(bad)) refused(await world.signIn(signed), "/login?error=sign_in_failed", why);
  // The same from the app, and it says who it is in every other place.
  for (const [why, signed] of Object.entries(bad)) {
    const headers = { ...(signed && { "Cf-Access-Jwt-Assertion": signed }), "Cf-Access-Authenticated-User-Email": OLIVE, Cookie: `CF_Authorization=${good}` };
    refused(await world.send("GET", `/signin?for=app&challenge=${challenge("x")}`, { headers }), "opencozy://signin?error=sign_in_failed", why);
  }
  for (const nobody of ["nobody@example.test", `x${OLIVE}`, `${OLIVE}.example`, " "]) refused(await world.signIn(token(nobody)), "/login?error=no_adult", nobody);

  const me = await session(await world.signIn(good)).get("/auth/me");
  assert.equal(me.status, 200, me.text);
  assert.deepEqual([me.body.adult.email, me.body.household.name], [OLIVE, "Maple House"]);
  refused(await world.signIn(good), "/login?error=sign_in_failed", "used before");
  // Many at the same moment: one gets in.
  const once = token(OLIVE);
  const all = await Promise.all(Array.from({ length: 5 }, () => world.signIn(once)));
  assert.equal(all.filter((answer) => answer.headers.get("Set-Cookie")).length, 1);
  // Written in another way it is the same address.
  session(await world.signIn(token(" Olive@Example.TEST ")));
  assert.equal(asked.times, 1, "all of these together ask Access for its keys once");
});

test("a token counts once, and one that has become too old in the meantime doesn't count at all", async () => {
  const now = Math.floor(Date.now() / 1000);
  const enter = (until, token = randomBytes(32).toString("hex")) => world.object("DIRECTORY", "directory", { Enter: { token, until, address: "nobody's" } });
  const token = randomBytes(32).toString("hex");
  assert.deepEqual([await enter(now + 60, token), await enter(now + 60, token)], ["Nowhere", "Used"]);
  assert.equal(await enter(now - 2), "Used");
});

test("a sign-in leads to a page of this app and nowhere else", async () => {
  const lead = async (next) => {
    const answer = await world.signIn(token(OLIVE), { path: `/signin?next=${encodeURIComponent(next)}` });
    session(answer);
    return answer.headers.get("Location");
  };
  for (const [next, to] of [["/", "/"], ["/manage/chores?day=1#top", "/manage/chores?day=1#top"], ["/a/../b", "/b"]]) assert.equal(await lead(next), to);
  const away = ["https://another.example/", "//another.example", "/\\another.example", "/\t/another.example", "/.//another.example", "another.example", "javascript:alert(1)", "/api/auth/me", "/signin", "/signin?next=/", "/login", "/x/../api/today", ""];
  for (const next of away) assert.equal(await lead(next), "/", next);
});

test("a new sign-in replaces the browser's session, signing out ends it, and it ends by itself", async () => {
  const first = session(await world.signIn(token(OLIVE)));
  const second = session(await world.signIn(token(OLIVE), { cookie: `__Host-session=${first.secret}` }));
  assert.equal((await first.get("/auth/me")).status, 401);
  assert.equal((await second.get("/auth/me")).status, 200);
  // A session's token is worth nothing anywhere else.
  for (const headers of [{ Authorization: `Bearer ${second.secret}` }, { Authorization: `Bearer ocp_${second.secret}` }, { Cookie: `__Host-display=${second.secret}` }]) {
    assert.equal((await world.send("GET", "/api/auth/me", { headers })).status, 401);
  }
  const out = await second.send("POST", "/auth/logout");
  assert.match(out.headers.get("Set-Cookie"), /^__Host-session=; .*Max-Age=0/);
  assert.equal(out.status, 204);
  assert.equal((await second.get("/auth/me")).status, 401);

  const third = session(await world.signIn(token(OLIVE)));
  await maple.pass(30 * 86_400 - 60);
  assert.equal((await third.get("/auth/me")).status, 200);
  await maple.pass(60);
  assert.equal((await third.get("/auth/me")).status, 401);
});

test("a parent signs out everywhere else, and stays here and on their phone", async () => {
  const home = await world.family({ name: "Maple House", adults: [["Olive", `${randomBytes(8).toString("hex")}@example.test`], ["Ash", `${randomBytes(8).toString("hex")}@example.test`]], children: ["Robin"] });
  const [here, elsewhere, phone, ash] = await Promise.all([home.as("adult"), home.as("adult"), home.as("phone"), home.as("adult", { adult: home.adults[1] })]);
  const webView = caller(world, { kind: "adult", secret: (await phone.send("POST", "/phone/web-session")).headers.get("Set-Cookie").match(/=([\w-]{43});/)[1] });
  const live = await elsewhere.listen();
  assert.equal((await here.send("POST", "/auth/logout-others")).status, 204);
  assert.ok(await live.end(), "its live updates end");
  const all = await Promise.all([elsewhere, here, webView, ash].map((one) => one.get("/auth/me")));
  assert.deepEqual([...all, await phone.get("/phone/session")].map(({ status }) => status), [401, 200, 200, 200, 200]);
});

test("a parent's session that has ended doesn't end the wall's in the same browser", async () => {
  const [adult, wall] = [await maple.as("adult"), await maple.as("display", { scopes: ["today"] })];
  const cookies = `__Host-session=${adult.secret}; __Host-display=${wall.secret}`;
  const household = () => world.send("GET", "/api/household", { headers: { Cookie: cookies } });
  assert.equal((await household()).status, 200); // from now on the Worker remembers the session
  assert.equal((await adult.send("POST", "/auth/logout")).status, 204);
  assert.equal((await household()).status, 200);
});

test("a wall where a parent signs in is a wall no more", async () => {
  const wall = await maple.as("display", { scopes: ["today"] });
  const cookies = (await world.signIn(token(OLIVE), { cookie: wall.cookie })).headers.getSetCookie();
  assert.match(cookies[1], /^__Host-display=; Path=\/; Max-Age=0;/);
  assert.equal((await wall.get("/today")).status, 401);
  assert.equal((await world.send("GET", "/api/auth/me", { headers: { Cookie: cookies[0].split(";")[0] } })).status, 200);
});

test("no parent signs in on a child's device", async () => {
  const cookie = "__Host-device=anything";
  refused(await world.signIn(token(OLIVE), { cookie }), "/login?error=kid_device");
  refused(await world.signIn(token(OLIVE), { cookie, path: `/signin?for=app&challenge=${challenge("x")}` }), "opencozy://signin?error=kid_device");
  // Where a child's page is signed in, a parent's cookie beside it counts for nothing.
  const [adult, page] = [await maple.as("adult"), await maple.as("device-web")];
  const both = { Cookie: `__Host-session=${adult.secret}; __Host-device=${page.secret}` };
  assert.equal((await world.send("GET", "/api/auth/me", { headers: both })).status, 403);
});

const code = async (verifier, email = OLIVE) => {
  const answer = await world.signIn(token(email), { path: `/signin?for=app&challenge=${challenge(verifier)}` });
  assert.equal(answer.headers.get("Set-Cookie"), null);
  return /^opencozy:\/\/signin\?code=([\w-]{43})$/.exec(answer.headers.get("Location"))[1];
};
const swap = (one, verifier) => world.send("POST", "/api/phone/sessions", { body: { code: one, verifier, deviceName: "Olive's phone" } });

test("the app's code works once, for two minutes, and only with what the app kept", async () => {
  const [verifier, another] = [1, 2].map(() => randomBytes(32).toString("base64url"));
  const good = await code(verifier);
  const made = await swap(good, verifier);
  assert.equal(made.status, 201, made.text);
  assert.match(made.body.token, /^ocp_[\w-]{43}$/);
  assert.equal(made.body.session.name, "Olive's phone");
  const phone = caller(world, { kind: "phone", secret: made.body.token });
  assert.equal((await phone.get("/phone/session")).body.me.adult.email, OLIVE);
  assert.equal((await swap(good, verifier)).status, 401, "used");

  const stolen = await code(verifier);
  assert.equal((await swap(stolen, another)).status, 401, "with another app's text");
  assert.equal((await swap(stolen, verifier)).status, 401, "after somebody tried it");
  const late = await code(verifier);
  await maple.pass(121);
  assert.equal((await swap(late, verifier)).status, 401, "late");
  assert.equal((await swap(another, verifier)).status, 401, "made up");
  refused(await world.signIn(token(OLIVE), { path: "/signin?for=app&challenge=short" }), "opencozy://signin?error=sign_in_failed");

  assert.equal((await phone.send("DELETE", "/phone/session")).status, 204);
  assert.equal((await phone.get("/phone/session")).status, 401);
});

test("a removed parent is out everywhere, at once", async () => {
  const [, ash] = maple.adults;
  const theirs = [session(await world.signIn(token("ash@example.test"))), await maple.as("phone", { adult: ash }), await maple.as("display", { scopes: ["today"] })];
  await maple.rows(`UPDATE credential SET owner = '${ash}' WHERE id = '${theirs[2].id}'`); // their own wall screen
  const verifier = randomBytes(32).toString("base64url");
  const waiting = await code(verifier, "ash@example.test");
  for (const one of theirs) assert.equal((await one.get("/today")).status, 200);
  assert.equal((await (await maple.as("adult")).send("DELETE", `/adults/${ash}`)).status, 204);
  for (const one of theirs) assert.equal((await one.get("/today")).status, 401, one.kind);
  assert.equal((await swap(waiting, verifier)).status, 401);
  refused(await world.signIn(token("ash@example.test")), "/login?error=no_adult");
  assert.equal((await (await maple.as("adult")).get("/today")).status, 200, "the others stay");
});

test("while a household hasn't moved here, a parent can sign in, and its days stay closed", async () => {
  const later = await world.family({ name: "Later House", adults: [["Fern", "fern@example.test"]], children: ["Lark"], started: false });
  const fern = session(await world.signIn(token("fern@example.test")));
  assert.equal((await fern.get("/auth/me")).status, 200);
  assert.deepEqual((await fern.get("/started")).body, { started: false });
  const device = { "X-OpenCozy-Device": (await later.as("device")).id }; // without a signature
  assert.deepEqual((await world.send("GET", "/api/started", { headers: device })).body, { started: false });
  assert.equal((await world.send("GET", "/api/today", { headers: device })).status, 409);
  for (const answer of [await fern.get("/today"), await fern.post("/children", { name: "Finch" }), await (await later.as("phone")).get("/inbox")]) {
    assert.deepEqual([answer.status, answer.body.error.code], [409, "not_started"]);
  }
});

test("before a household has started, a parent can pair an iPad and a wall and make a key for the house, and change nothing else", async () => {
  const home = await world.family({ name: "Soon House", adults: [["Fern", "soon@example.test"]], children: ["Lark"], started: false });
  const [lark] = home.children;
  const fern = session(await world.signIn(token("soon@example.test")));
  // What the two pages load: Devices, then Displays.
  const read = async (path) => {
    const answer = await fern.get(path);
    assert.equal(answer.status, 200, `${path}: ${answer.text}`);
    return answer.body;
  };
  assert.deepEqual((await read("/children")).items.map(({ id }) => id), [lark]);
  assert.deepEqual((await read("/devices")).devices, []);
  assert.deepEqual(await read("/displays"), []);
  await read("/views");

  const offer = await fern.made("/devices/pairings", { childId: lark });
  const key = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const publicKey = Buffer.from(point(key.publicKey), "base64url").toString("base64");
  const proof = sign("sha256", Buffer.from(["OPENCOZY-PAIR-V1", offer.code, publicKey].join("\n")), { key: key.privateKey, dsaEncoding: "ieee-p1363" }).toString("base64url");
  const headers = { "CF-Connecting-IP": address() };
  const paired = await world.send("POST", "/api/device/pair", { headers, body: { code: offer.code, publicKey, proof, platform: "ios", name: "Lark's iPad" } });
  assert.equal(paired.status, 201, paired.text);
  assert.deepEqual((await read("/devices")).devices.map(({ id }) => id), [paired.body.device.id]);

  const screen = await world.send("POST", "/api/display/pairings", { headers });
  const wall = await fern.made("/displays", { code: screen.body.code, name: "Kitchen", scopes: ["today"] });
  const Cookie = screen.headers.get("Set-Cookie").split(";")[0];
  assert.equal((await world.send("POST", "/api/display/pairings/claim", { headers: { ...headers, Cookie } })).status, 200);
  assert.deepEqual((await read("/displays")).map(({ id }) => id), [wall.id]);

  // The house is set up before the evening of the move: its key hears `not_started`, and a wrong one 401.
  const { credential, secret } = await fern.made("/credentials", { kind: "service", name: "TV gate", scopes: ["tv:gate"], allChildren: true });
  const gate = async (key) => (await world.send("GET", "/api/tv/allowances", { headers: { Authorization: `Bearer ${key}` } })).body.error.code;
  assert.equal(await gate(secret), "not_started");
  assert.deepEqual((await read("/credentials")).items.map(({ id }) => id), [credential.id]);
  const lost = await fern.made("/credentials", { kind: "service", name: "Lost", scopes: ["tv:report"], allChildren: true });
  assert.equal((await fern.send("DELETE", `/credentials/${lost.credential.id}`)).status, 204);
  assert.notEqual(await gate(lost.secret), "not_started");

  const changes = [
    ["POST", "/children", { name: "Finch" }],
    ["POST", "/views", { name: "Kitchen", cards: [{ kind: "today", size: "full" }] }],
    ["POST", "/chores", { childId: lark, title: "Feed the cat", points: 5 }],
    ["PATCH", `/devices/${paired.body.device.id}`, { name: "Other" }],
    ["DELETE", `/displays/${wall.id}`],
  ];
  for (const [method, path, body] of changes) assert.equal((await fern.send(method, path, body)).body?.error?.code, "not_started", `${method} ${path}`);
});

test("one network can't try to sign in without end", async () => {
  const network = address();
  // More than twice what is allowed: the count starts again with each minute, which can fall in between.
  const tokens = Array.from({ length: 200 }, () => token(OLIVE));
  const answers = await Promise.all(tokens.map((one) => world.signIn(one, { network })));
  const kept = answers.findIndex((answer) => !answer.headers.get("Set-Cookie"));
  assert.notEqual(kept, -1);
  refused(answers[kept], "/login?error=sign_in_failed");
  session(await world.signIn(tokens[kept])); // from elsewhere the same token is good

  const body = { code: "x".repeat(43), verifier: "x".repeat(43), deviceName: "x" };
  const swaps = await Promise.all(tokens.map(() => world.send("POST", "/api/phone/sessions", { body, headers: { "CF-Connecting-IP": network } })));
  assert.ok(swaps.some((answer) => answer.status === 429));
});

test("under another name, or without its settings, it is closed", async () => {
  const signed = token(OLIVE);
  const elsewhere = await world.server.fetch("https://another.example/signin", { headers: { "Cf-Access-Jwt-Assertion": signed }, redirect: "manual" });
  assert.deepEqual([elsewhere.status, elsewhere.headers.get("Set-Cookie")], [421, null]);
  session(await world.signIn(signed)); // the token was good
  await each(["ACCESS_TEAM", "ACCESS_AUDIENCE", "ADDRESS_KEY", "HOST"], async (missing) => {
    const without = (all) => Object.fromEntries(Object.entries(all).filter(([name]) => name !== missing));
    const half = await start({ config: { ...here.config, vars: without(here.config.vars) }, secrets: without(here.secrets) });
    try {
      const answer = await half.signIn(token(OLIVE));
      const [status, to] = missing === "HOST" ? [421, null] : [303, "/login?error=sign_in_failed"];
      assert.deepEqual([answer.status, answer.headers.get("Location"), answer.headers.get("Set-Cookie")], [status, to, null], `${SITE} without ${missing}`);
    } finally {
      await half.close();
    }
  });
});

test("a phone's web view has a session that is the phone's own: no younger, no longer, and gone with it", async () => {
  const home = await world.family({ name: "Phone House", adults: [["Moss", "moss@example.test"]], children: ["Lark"] });
  const adult = await home.as("adult");
  const open = async (phone) => {
    const answer = await phone.post("/phone/web-session");
    assert.deepEqual([answer.status, answer.text, answer.headers.get("Cache-Control")], [204, "", "no-store"]);
    const [, secret, seconds] = /^__Host-session=([\w-]{43}); Path=\/; Max-Age=(\d+); HttpOnly; Secure; SameSite=Lax$/.exec(answer.headers.get("Set-Cookie"));
    return Object.assign(caller(world, { kind: "adult", secret }), { seconds: Number(seconds) });
  };
  const status = async (one) => (await one.get("/auth/me")).status;

  const phone = await home.as("phone");
  const signedIn = (await phone.get("/phone/session")).body.me.signedInAt;
  await home.pass(11 * 60); // too long ago for what needs a recent sign-in
  const first = await open(phone);
  assert.equal((await first.get("/auth/me")).body.signedInAt, signedIn);
  const key = operations.find((one) => one.recent && one.actors.includes("adult") && one.method === "POST");
  assert.equal((await first.post(key.path, key.example)).body.error.code, "reauthentication_required");
  const second = await open(phone);
  assert.deepEqual([await status(first), await status(second)], [401, 200], "one at a time");

  // In the last days of the phone it is shorter.
  await home.pass(90 * 86_400 - 3600);
  assert.equal(await status(phone), 403, "a phone asks elsewhere, but is still signed in");
  const last = await open(phone);
  assert.ok(last.seconds > 0 && last.seconds < 3600, String(last.seconds));
  await home.pass(3600);
  assert.deepEqual([(await phone.get("/phone/session")).status, await status(last)], [401, 401]);

  // Whichever way the phone goes, its web view goes too. Another phone stays.
  const parent = await home.as("adult");
  const stays = await open(await home.as("phone"));
  for (const end of [(one) => one.send("DELETE", "/phone/session"), (one) => parent.send("DELETE", `/phones/${one.id}`)]) {
    const other = await home.as("phone");
    const web = await open(other);
    for (const one of [other, web]) {
      assert.deepEqual((await one.get("/phones")).body.items.filter(({ current }) => current).map(({ id }) => id), [other.id]);
    }
    assert.equal((await end(other)).status, 204);
    assert.deepEqual([(await other.get("/phone/session")).status, await status(web)], [401, 401]);
  }
  // An ID that isn't a phone's or a wall's ends nothing.
  const wall = await home.as("display", { scopes: ["today"] });
  for (const path of ["phones", "displays"]) {
    assert.equal((await parent.send("DELETE", `/${path}/${home.adults[0]}`)).status, 404, path);
  }
  assert.equal((await parent.send("DELETE", `/phones/${wall.id}`)).status, 404);
  assert.deepEqual([await status(parent), await status(stays), (await wall.get("/household")).status], [200, 200, 200]);
  // And the other way round: signing out in the web view signs the phone out.
  const other = await home.as("phone");
  const web = await open(other);
  assert.equal((await web.send("POST", "/auth/logout")).status, 204);
  assert.deepEqual([(await other.get("/phone/session")).status, await status(web), await status(stays)], [401, 401, 200]);
  assert.equal(await status(adult), 401, "that one ran out by itself");
});
