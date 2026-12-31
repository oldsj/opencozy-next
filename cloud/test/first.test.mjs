// The script with which the owner puts the first version online. It runs as it is, against a made-up account
// (local/up/) and the real Worker: no key, name or address gets out, no wrong setting at Access gets through, and after a failure it
// goes on without making anything twice.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { account, ACCOUNT, HOST, KEY, OTHER } from "../local/up/cloudflare.mjs";
import * as apple from "../local/outside/apple.mjs";

const SECRET = "GOCSPX-made-up-client-secret";
const [olive, kit] = ["olive@example.test", "kit@example.test"];
const [robin, sage] = [crypto.randomUUID(), crypto.randomUUID()];

/** Runs the script and answers what it asks. An answer is a text or a function. */
async function run(cloud, what, answers) {
  const child = spawn(process.execPath, ["--import", join(import.meta.dirname, "../local/up/preload.mjs"), "up.mjs", ...(what ? [what] : [])], { cwd: cloud.folder, env: cloud.env });
  const [said, asked] = [[], []];
  let [screen, seen, unknown] = ["", 0];
  child.stdout.setEncoding("utf8").on("data", (text) => {
    screen += text;
    if (process.env.SHOW) process.stdout.write(text);
    const question = screen.slice(seen);
    if (!/[:?)>] $/.test(question)) return;
    seen = screen.length;
    const [name, answer] = Object.entries(answers).find(([part]) => question.trimEnd().split("\n").at(-1).includes(part)) ?? [];
    if (name === undefined) { unknown = question; child.kill(); return; }
    asked.push(name);
    child.stdin.write(`${typeof answer === "function" ? answer(question) : answer}\n`);
  });
  child.stderr.setEncoding("utf8").on("data", (text) => { said.push(text); if (process.env.SHOW) process.stdout.write(text); });
  child.stdin.on("error", () => {});
  const code = await new Promise((done) => child.on("close", done));
  assert.equal(unknown, undefined, `it asked something else:\n${screen}`);
  if (cloud.broken) throw cloud.broken;
  return { code, screen, asked, errors: said.join(""), report: /Copy from here[^\n]*\n([^]*)\n=+ to here/.exec(screen)?.[1] ?? "" };
}

/** The password manager: what was on the clipboard under each name. */
function answersFor(cloud) {
  const saved = {};
  let [name, wrong] = [undefined, true];
  return {
    saved,
    "Paste the key": KEY,
    "Paste the address of the page": `https://dash.cloudflare.com/${ACCOUNT}/api-tokens`,
    "The address that the app gets": HOST,
    "The client ID": "1234-made-up.apps.googleusercontent.com",
    "Paste the client secret": SECRET,
    "Google is set up": "",
    "Your Google address": olive,
    "Press Enter when it is added": "",
    "Press Enter when it is saved": (question) => { name = /name: (OpenCozy .+)\n/.exec(question)[1]; saved[name] = cloud.clipboard; return ""; },
    // The first time something else is on the clipboard, so it isn't saved.
    "Now copy it from there": () => { const text = wrong ? "something else" : saved[name]; wrong = false; assert.equal(cloud.clipboard, ""); return text; },
    // Another of the three first, whenever it asks for one.
    "Copy OpenCozy ": (question) => {
      const asked = /Copy (OpenCozy .+?) from/.exec(question)[1];
      const other = !question.includes(`That isn't ${asked}`);
      return saved[other ? Object.keys(saved).find((one) => one !== asked) : asked];
    },
    ".p8 file": join(cloud.at, "AuthKey_MADEUPKEY1.p8"),
    "The key's ID": "",
    "The team ID": apple.vars.APNS_TEAM_ID,
    "The app's bundle ID": apple.vars.APNS_TOPIC,
    "Did it do both?": "yes",
    "The household's name": "Maple House",
    "Your first name": "Olive",
    ...typedAgain(),
    "Their Google address": kit,
    "Their color": "lilac",
    "Type yes if that is right": "yes",
  };
}

/** The same names once more. */
function typedAgain() {
  const [parents, children] = [["Kit", ""].values(), ["ROBIN", "Wren", ""].values()];
  return { "Another parent's first name": () => parents.next().value, "A child's first name": () => children.next().value };
}

test("the first version goes online, also after failures on the way, and nothing private gets out", { timeout: 60_000 }, async () => {
  const cloud = await account();
  try {
    cloud.as = olive;
    writeFileSync(join(cloud.at, "AuthKey_MADEUPKEY1.p8"), apple.key);
    writeFileSync(join(cloud.folder, "ids.json"), JSON.stringify({ robin, sage }));
    const { saved, ...answers } = answersFor(cloud);

    // The Worker doesn't go up. What was made before that stays, and so do the keys that were saved.
    cloud.fails = (name, { args, url }) => {
      if (url?.includes("/zones?") && cloud.zone === "pending") cloud.zone = cloud.looked ? "active" : ((cloud.looked = true), "pending");
      return name === "wrangler" && args[0] === "deploy" ? { before: Response.json({ status: 1, error: `Some error. ${KEY}` }) } : undefined;
    };
    const first = await run(cloud, undefined, answers);
    assert.equal(first.code, 1);
    assert.match(first.report, /STOPPED: wrangler deploy failed/);
    assert.match(first.screen, /domain isn't active here yet/);
    const keys = { ...saved };
    const day = new Date().toLocaleDateString("en-CA");
    assert.deepEqual(Object.keys(keys).sort(), ["ADDRESS_KEY", "OBJECT_KEY", "SEAL_KEY"].map((name) => `OpenCozy ${name} ${day}`));

    // It goes up, but the answer to `Make` is lost.
    let lost = false;
    cloud.fails = (_, { url, body }) => {
      if (lost || !url?.includes("/ask/") || !body.startsWith('{"Make"')) return undefined;
      lost = true;
      return { after: new Response(null, { status: 500 }) };
    };
    const second = await run(cloud, undefined, answers);
    assert.equal(second.code, 1, second.screen);
    assert.ok(lost);
    assert.match(second.report, /yes {2}Apple takes the key/);
    assert.deepEqual(cloud.signedIn, ["/login?error=no_adult", "/login?error=no_adult"], "that is what the owner is told to look for");
    assert.deepEqual(saved, keys, "no second key");

    assert.match(second.screen, /Known to the house/);
    assert.match(second.screen, /The house also knows sage/);

    // The family is there, so nobody is asked to sign in as if it weren't. What is typed otherwise now doesn't count.
    const otherwise = await run(cloud, undefined, { ...answers, ...typedAgain(), "The household's name": "Oak House" });
    assert.equal(otherwise.code, 1, otherwise.screen);
    assert.match(otherwise.report, /STOPPED: The family is there already/);
    assert.equal(cloud.signedIn.length, 2);
    assert.ok(existsSync(join(cloud.folder, "ids.json")));

    // The rest, without asking for the family. The copy for practice can't be erased, and the next run does that.
    cloud.fails = (_, { url, body }) => (url?.includes("/ask/") && body.includes('"Erase"') ? { before: new Response(null, { status: 500 }) } : undefined);
    const copied = await run(cloud, undefined, answers);
    assert.equal(copied.code, 0, copied.screen + copied.errors);
    assert.match(copied.report, /NO {3}Bringing the backup back didn't work/);
    assert.ok(!existsSync(join(cloud.folder, "ids.json")));
    cloud.fails = () => undefined;
    const third = await run(cloud, undefined, answers);
    assert.equal(third.code, 0, third.screen + third.errors);
    assert.ok(!third.asked.includes("The household's name"));
    assert.match(third.screen, /The copy from an earlier run is erased/);
    assert.match(third.report, /yes {2}The backup was brought back as a copy, it was the same, and the copy is gone/);
    assert.equal(cloud.signedIn.at(-1), "/", "now the owner is in");
    assert.deepEqual(saved, keys);
    for (const name of Object.keys(keys)) assert.equal(cloud.secrets[name.split(" ")[1]], keys[name], "each key where it belongs");
    assert.doesNotMatch(third.report, /NO /);

    // What is there now.
    assert.equal(cloud.operator, undefined, "the operator's Worker is gone");
    assert.equal(cloud.clipboard, "");
    assert.deepEqual([...new Set(cloud.familyFiles)], [0o600]);
    assert.deepEqual([cloud.app.workers_dev, cloud.app.preview_urls, cloud.app.vars.HOST], [false, false, HOST]);
    assert.equal(cloud.lock[0].condition.maxAgeSeconds, 14 * 86_400);
    const byName = Object.fromEntries(cloud.rules.map((rule) => [rule.name ?? rule.type, rule]));
    assert.deepEqual(Object.keys(byName).sort(), ["app_launcher", "opencozy", "opencozy-operator"]);
    const people = ({ policies }) => policies.flatMap(({ decision, include }) => [decision, ...include.map(({ email }) => email.email)]);
    assert.deepEqual(people(byName.opencozy), ["allow", olive, kit]);
    assert.deepEqual(people(byName["opencozy-operator"]), ["allow", olive]);

    // One more backup, and `away`, which wants the name of the family.
    const backup = await run(cloud, "backup", answers);
    assert.equal(backup.code, 0, backup.screen + backup.errors);
    const refused = await run(cloud, "away", { ...answers, "A FAMILY IS HERE": "" });
    assert.equal(refused.code, 1);
    assert.ok(cloud.app && cloud.rules.length === 3, "nothing was removed");
    const away = await run(cloud, "away", { ...answers, "A FAMILY IS HERE": "maple house", "Type yes to delete": "yes" });
    assert.equal(away.code, 0, away.screen + away.errors);
    assert.deepEqual([cloud.app, cloud.rules, cloud.domains, cloud.bucket], [undefined, [], [], "opencozy-backups"]);

    // What got out.
    const appleKey = apple.key.split("\n")[1];
    const secrets = [KEY, SECRET, ...Object.values(keys), appleKey];
    const names = ["olive", "kit@", "robin", "wren", "maple", "oak house", HOST, "made-up", ACCOUNT, apple.vars.APNS_TEAM_ID];
    for (const { screen, errors, report } of [first, second, otherwise, copied, third, backup, refused, away]) {
      for (const one of secrets) assert.ok(!(screen + errors).includes(one), "a key on the screen");
      for (const one of names) assert.ok(!report.toLowerCase().includes(one.toLowerCase()), `${one} in the report:\n${report}`);
    }
    for (const { name, args, env } of cloud.commands) {
      for (const one of [...secrets, "Maple", "Wren", olive, kit]) assert.ok(!args.join(" ").includes(one), `${name} got something private as an argument`);
      if (name !== "wrangler") for (const one of secrets) assert.ok(!JSON.stringify(env).includes(one), `${name} got a key`);
    }
    const left = [cloud.temp, cloud.folder].flatMap((at) => readdirSync(at, { recursive: true, withFileTypes: true })).filter((one) => one.isFile() && !one.parentPath.includes("node_modules"));
    for (const one of left) {
      const text = readFileSync(join(one.parentPath, one.name), "utf8");
      for (const secret of [...secrets, "Maple", "Wren", olive, kit]) assert.ok(!text.includes(secret), `something private stayed in ${one.name}`);
    }
    assert.deepEqual(JSON.parse(readFileSync(join(cloud.folder, ".private/made.json"), "utf8")), { rules: [], round: 2 });
  } finally {
    await cloud.close();
  }
});

test("when Access refuses the second check, it is set by hand, and nothing goes up before it is right", { timeout: 60_000 }, async () => {
  const cloud = await account();
  try {
    cloud.zone = "active";
    cloud.fails = (_, { method, url }) => (method === "PATCH" && url.endsWith("/access/organizations") ? { before: Response.json({ success: false, errors: [{ code: 12062, message: "access.api.error.invalid_org_config" }] }, { status: 400 }) } : undefined);
    const byHand = [
      { allowed_authenticators: ["biometrics", "security_key"], session_duration: "24h" },
      { allowed_authenticators: ["biometrics", "security_key"], session_duration: "0m", amr_matching_session_duration: "24h" },
    ];
    const answers = answersFor(cloud);
    const stopped = await run(cloud, undefined, { ...answers, "Press Enter when that is set": () => {
      const mfa_config = byHand.shift();
      if (!mfa_config) return "stop";
      cloud.org = { ...cloud.org, session_duration: "15m", mfa_config };
      return "";
    } });
    assert.equal(stopped.code, 1, stopped.screen);
    assert.match(stopped.report, /STOPPED: Access doesn't have these settings of the team: mfa_config.amr_matching_session_duration/);
    assert.deepEqual([byHand.length, cloud.app, cloud.rules], [0, undefined, []]);

    // Set right by hand, it goes on to the rules without asking Access to change anything.
    cloud.org.mfa_config = { allowed_authenticators: ["security_key", "biometrics"], session_duration: "0h0m0s" };
    const refuses = cloud.fails;
    cloud.fails = (name, asked) => refuses(name, asked) ?? (asked.method === "POST" && asked.url.endsWith("/access/apps") ? { before: Response.json({ success: false, errors: [{ code: 1, message: "not yet" }] }, { status: 400 }) } : undefined);
    const on = await run(cloud, undefined, answers);
    assert.match(on.report, /yes {2}The second check is on[^]*STOPPED: Cloudflare refused to turn on Access's start page/);
  } finally {
    await cloud.close();
  }
});

test("the app moves to another address with the same rule, and the old one stays guarded until it is gone", { timeout: 60_000 }, async () => {
  const cloud = await account();
  try {
    cloud.zone = "active";
    cloud.as = olive;
    writeFileSync(join(cloud.at, "AuthKey_MADEUPKEY1.p8"), apple.key);
    const { saved: _, ...first } = answersFor(cloud);
    const answers = { ...first, "The new address of the app": OTHER, "Nobody lives there any more": "" };
    const up = await run(cloud, undefined, { ...answers, "Did it do both?": "3" });
    assert.match(up.report, /NO {3}Signing in, the first time/, up.screen);
    const [secrets, { aud }] = [{ ...cloud.secrets }, cloud.rules.find(({ name }) => name === "opencozy")];
    const now = () => {
      const { aud, domain, destinations } = cloud.rules.find(({ name }) => name === "opencozy");
      return { host: cloud.app.vars.HOST, leads: cloud.domains.map(({ hostname }) => hostname), aud, guarded: [domain, destinations.map(({ uri }) => uri)] };
    };
    const before = now();
    // Access names the other parent first. The operator stays who it was.
    const people = (name) => cloud.rules.find((one) => one.name === name).policies[0].include.map(({ email }) => email.email);
    cloud.rules.find(({ name }) => name === "opencozy").policies[0].include.unshift({ email: { email: kit } });

    // Its own address changes nothing.
    const same = await run(cloud, "move", { ...answers, "The new address of the app": HOST });
    assert.match(same.report, /STOPPED: That is its address already/);
    // The new address can't lead to the Worker, so the old one goes on.
    cloud.fails = (_, { method, url }) => (method === "PUT" && url.endsWith("/workers/domains") ? { before: Response.json({ success: false, errors: [{ code: 1, message: "there is a DNS record" }] }, { status: 409 }) } : undefined);
    const refused = await run(cloud, "move", answers);
    assert.match(refused.report, /STOPPED: Cloudflare refused to lead the address to the Worker/);
    assert.deepEqual([now().host, now().leads], [before.host, before.leads]);
    cloud.fails = () => undefined;

    // It moves. The old address is taken away another day, and is guarded until then.
    const moved = await run(cloud, "move", answers);
    assert.equal(moved.code, 0, moved.screen + moved.errors);
    assert.equal(cloud.signedIn.at(-1), "/login?error=no_adult", "the Worker takes what Access sends for the new address");
    assert.deepEqual(now(), { host: OTHER, leads: [HOST, OTHER], aud, guarded: [`${OTHER}/signin`, [`${OTHER}/signin`, `${HOST}/signin`]] });
    // Without what an earlier run remembered, it still finds its rule.
    writeFileSync(join(cloud.folder, ".private/made.json"), JSON.stringify({ rules: [], account: ACCOUNT }));
    const rest = await run(cloud, "move", { ...answers, "Nobody lives there any more": "yes" });
    assert.equal(rest.code, 0, rest.screen + rest.errors);
    assert.deepEqual(now(), { host: OTHER, leads: [OTHER], aud, guarded: [`${OTHER}/signin`, [`${OTHER}/signin`]] });
    // And back again, by the same way.
    const back = await run(cloud, "move", { ...answers, "The new address of the app": HOST, "Nobody lives there any more": "yes" });
    assert.equal(back.code, 0, back.screen + back.errors);
    assert.deepEqual(now(), before);
    assert.deepEqual([cloud.secrets, cloud.rules.length], [secrets, 3], "the same keys and rules");
    assert.deepEqual([people("opencozy"), people("opencozy-operator")], [[kit, olive], [olive]]);
    for (const { report } of [same, refused, moved, rest, back]) for (const one of [HOST, OTHER, "olive", "made-up"]) assert.ok(!report.includes(one), `${one} in the report:\n${report}`);
  } finally {
    await cloud.close();
  }
});

const first = (rule, more) => ({ ...rule, policies: [{ ...rule.policies[0], ...more }] });
const wrong = {
  "a session that lasts": { change: (rule) => ({ ...rule, session_duration: "24h" }) },
  "a session without a length": { change: ({ session_duration: _, ...rule }) => rule },
  "a longer session in the policy": { change: (rule) => first(rule, { session_duration: "24h" }) },
  "no second check": { change: ({ mfa_config: _, ...rule }) => rule },
  "a policy that turns off the second check": { change: (rule) => first(rule, { mfa_config: { mfa_disabled: true } }) },
  "everybody": { change: (rule) => first(rule, { include: [{ everyone: {} }] }) },
  "one more address": { change: (rule) => first(rule, { include: [...rule.policies[0].include, { email: { email: "wolf@example.test" } }] }) },
  "a policy that lets past": { change: (rule) => first(rule, { decision: "bypass" }) },
  "a second policy": { change: (rule) => ({ ...rule, policies: [...rule.policies, { name: "all", decision: "allow", include: [{ everyone: {} }] }] }) },
  "another way to sign in": { change: (rule) => ({ ...rule, allowed_idps: ["google", "one-time-pin"] }) },
  "Managed OAuth": { change: (rule) => ({ ...rule, oauth_configuration: { enabled: true } }) },
  "another rule for the same address": { rules: [{ id: "other", name: "other", type: "self_hosted", domain: "*.example.test", policies: [] }] },
};
for (const [name, settings] of Object.entries(wrong)) {
  test(`with ${name} at Access, nothing goes up`, { timeout: 60_000 }, async () => {
    const cloud = await account(settings);
    try {
      cloud.zone = "active";
      const { code, screen } = await run(cloud, undefined, answersFor(cloud));
      assert.equal(code, 1, screen);
      assert.match(screen, /STOPPED: (Access didn't take these settings of the rule opencozy|Another rule at Access is about the same addresses)/);
      assert.equal(cloud.app, undefined);
      assert.deepEqual(cloud.opened.filter((url) => url.includes(HOST)), [], "nobody signs in");
    } finally {
      await cloud.close();
    }
  });
}
