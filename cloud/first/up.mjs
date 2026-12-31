// Puts OpenCozy online for the first time, by the owner's own hand, on a Mac where no agent runs. It asks, does and checks
// one step after the other. After a failure, run it again: it goes on from there and makes nothing twice.
//   node up.mjs          everything, up to the family and its first backup
//   node up.mjs backup   one more backup of the family, now
//   node up.mjs apple    Apple's key for notifications, if it was skipped
//   node up.mjs again    puts up the version in this folder, and changes nothing else
//   node up.mjs move     the same family at another address, with the version in this folder. Back again: the same, with the old address
//   node up.mjs away     takes away what this made
//
// prepare.mjs makes the folder that this runs from. The key for today can change the whole account. It is pasted, never shown,
// and only in this script's memory and in the environment of wrangler and operator/ask.mjs while they run: never in a file or in
// a command's arguments. The same holds for the app's own keys. Names and addresses never reach the report.
import { spawn, spawnSync } from "node:child_process";
import { createHash, createPrivateKey, randomBytes, sign } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { connect } from "node:http2";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { browse, clipboard, digest, secret, Stopped, typed } from "./tools.mjs";

const here = import.meta.dirname;
const API = "https://api.cloudflare.com/client/v4";
const TOKENS = "https://dash.cloudflare.com/?to=/:account/settings/api-tokens";
const [APP, OPERATOR, BUCKET] = ["opencozy", "opencozy-operator", "opencozy-backups"];
/** What the key for today may do, as Cloudflare calls it. */
const MAY = {
  workers: "Workers: Admin",
  r2: "Workers R2 Storage: Edit",
  rules: "Access: Apps and Policies: Edit",
  team: "Access: Organizations, Identity Providers, and Groups: Edit",
  zone: "Zone: Read (for the domain)",
  routes: "Workers Routes: Edit (for the domain)",
};
/** The app's own keys. They are made here, and have to be kept outside Cloudflare. */
const KEYS = ["SEAL_KEY", "ADDRESS_KEY", "OBJECT_KEY"];
const KEY = /^[A-Za-z0-9+/]{43}=$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const NAME = /^.{1,40}$/;

const say = (text = "") => console.log(text);
const stop = (text) => { throw new Stopped(text); };
let step = 0;
const begin = (text) => say(`\n=== ${++step}. ${text}`);

/** What the report and Cloudflare's own texts must not show. */
const hidden = new Set();
const hide = (text) => [...hidden].sort((a, b) => b.length - a.length).reduce((all, one) => all.replace(new RegExp(RegExp.escape(one), "gi"), "(hidden)"), text);
const report = [];
const note = (line) => { say(`   ${line}`); report.push(line); };

/** What this made, for a later run on this Mac: Cloudflare's IDs, how far it came, and by what to know a saved key again. No key,
 *  name or address. */
const place = join(here, ".private", "made.json");
const made = existsSync(place) ? JSON.parse(readFileSync(place, "utf8")) : { rules: [] };
function remember(more) {
  Object.assign(made, more);
  mkdirSync(join(here, ".private"), { recursive: true, mode: 0o700 });
  writeFileSync(place, JSON.stringify(made), { mode: 0o600 });
}

/** A folder of its own for this run, which goes at the end. */
const work = mkdtempSync(join(tmpdir(), "opencozy-up-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));
/** Without settings that would lead wrangler or Node elsewhere. */
const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLOUDFLARE_|CF_|WRANGLER_|NODE_|npm_config_)|_proxy$/i.test(name)));

// --- Cloudflare ------------------------------------------------------------------------------------------------------
let key, account;

/** One question to Cloudflare. `why` is its own text when it says no. */
async function ask(method, path, body) {
  for (;;) {
    const answer = await fetch(`${API}${path.startsWith("/") ? "" : `/accounts/${account}/`}${path}`, {
      method,
      headers: { Authorization: `Bearer ${key}`, ...(body && { "Content-Type": "application/json" }) },
      body: body && JSON.stringify(body),
      redirect: "error",
      signal: AbortSignal.timeout(30_000),
    }).catch(() => undefined);
    if (!answer || answer.status >= 500) {
      if (typed("Cloudflare didn't answer. Press Enter to ask again, or type stop:", /^(stop)?$/)) stop("Cloudflare didn't answer.");
      continue;
    }
    const said = await answer.json().catch(() => ({}));
    const why = hide((said.errors ?? []).map(({ code, message }) => `${code}: ${message}`).join("; ") || `status ${answer.status}`);
    const ok = answer.ok && said.success !== false;
    return { ok, status: answer.status, result: said.result, why, refused: !ok && ([401, 403].includes(answer.status) || /\b(10000|9109):/.test(why)) };
  }
}

/** The same when there is no going on without it. `may` is the permission that it needs. */
async function must(what, may, ...asked) {
  for (;;) {
    const answer = await ask(...asked);
    if (answer.ok) return answer.result;
    if (!answer.refused) stop(`Cloudflare refused to ${what}: ${answer.why}`);
    say(`   The key may not ${what}. This is missing: ${may} (${answer.why})`);
    if (typed("Add it to the key at Cloudflare, then press Enter, or type stop:", /^(stop)?$/)) stop(`The key may not ${what}: ${may} is missing.`);
  }
}

/** What has to be switched on once in a new account, in the browser. */
const SWITCHES = [
  { may: MAY.workers, path: "workers/subdomain", page: "https://dash.cloudflare.com/?to=/:account/workers-and-pages", what: "Workers have no address of their own yet. Open Workers & Pages, and choose a subdomain there if it asks for one." },
  { may: MAY.r2, path: "r2/buckets", page: "https://dash.cloudflare.com/?to=/:account/r2/overview", what: "Storage isn't switched on yet. On the page of R2, add the R2 subscription. It costs nothing for this little, and wants a card." },
  { may: MAY.team, path: "access/organizations", page: "https://one.dash.cloudflare.com/", what: "Zero Trust isn't switched on yet. Choose a team name, which stays for good, and the Free plan. It wants a card." },
  { may: MAY.rules, path: "access/apps?per_page=100" },
];

/** Asks for the key, and proves with harmless questions that it may do what this needs. */
async function theKey(needs = SWITCHES, domains = needs === SWITCHES && "the app's domain") {
  begin("The key for today");
  if (needs === SWITCHES) say("   First: the app's domain has to be in this account already, active or not, because the key is limited to it.");
  say(`   If you use a clipboard manager, pause it now: keys go over the clipboard.
   In OpenCozy's own account: Create token. Name: opencozy today. Start from scratch.
   First policy, Entire Account:
     ${needs.map(({ may }) => may).join("\n     ")}${domains ? `
   Add policy, Specified Domains, ${domains}:
     Workers Routes: Edit
     Zone: Read` : ""}
   Token expiration > Custom: tomorrow. Review token > Create token.
   Keep it in your password manager for tonight: each run asks for it, and Cloudflare shows it only once.`);
  browse(TOKENS);
  for (;;) {
    key = secret("Paste the key", /^[\w-]{30,200}$/);
    account = made.account ?? /[0-9a-f]{32}/.exec(typed("Paste the address of the page you are on:", /dash\.cloudflare\.com\/[0-9a-f]{32}|^[0-9a-f]{32}$/))[0];
    hidden.add(key).add(account);
    const missing = [];
    for (const { may, path, page, what } of needs) {
      for (;;) {
        const { ok, result, why, refused } = await ask("GET", path);
        if (ok && result) break;
        // Cloudflare answers the same way for a key that may not ask, and for what isn't switched on. Only its text differs.
        const off = page && (!refused || /enable/i.test(why));
        if (!off) { missing.push(`${may} (${why})`); break; }
        say(`   ${what}`);
        browse(page);
        typed("Press Enter when that is done:", /^$/);
      }
    }
    if (!missing.length) break;
    for (const one of missing) say(`   This is missing: ${one}`);
    say("   Edit the key at Cloudflare, and paste it again.");
  }
  const others = (await must("list the Workers", MAY.workers, "GET", "workers/scripts")).map(({ id }) => id).filter((id) => ![APP, OPERATOR].includes(id));
  if (!made.account && others.length) {
    say(`   Other Workers are in this account: ${others.join(", ")}. OpenCozy is to have an account of its own.`);
    if (typed("Type yes if this is the right one all the same:", /^(yes)?$/) !== "yes") stop("That was the wrong account. Nothing was changed.");
  }
  remember({ account });
  subdomain = (await must("read the Workers' address", MAY.workers, "GET", "workers/subdomain")).subdomain;
  hidden.add(subdomain);
  say("   The key may do what this needs.");
}
let subdomain;

function wrangler(args, input = "") {
  const done = spawnSync(join(here, "node_modules/.bin/wrangler"), args, {
    cwd: work, encoding: "utf8", input,
    env: { ...env, CI: "1", CLOUDFLARE_API_TOKEN: key, CLOUDFLARE_ACCOUNT_ID: account, WRANGLER_LOG_PATH: join(work, "log"), WRANGLER_SEND_METRICS: "false" },
  });
  if (done.status !== 0) stop(`wrangler ${args[0]} failed:\n${hide(`${done.stdout}\n${done.stderr}\n${done.error?.message ?? ""}`).trim().slice(-1500)}`);
}

/** The Worker as it is at Cloudflare now: its settings, and which keys it has. Nothing if there is none. */
async function theWorker() {
  const { ok, status, result, why } = await ask("GET", `workers/scripts/${APP}/settings`);
  if (status === 404) return undefined;
  if (!ok) stop(`Cloudflare refused to show the Worker's settings: ${why}`);
  const of = (type) => (result.bindings ?? []).filter((one) => one.type === type);
  const vars = Object.fromEntries(of("plain_text").map(({ name, text }) => [name, text]));
  for (const one of [vars.HOST, vars.ACCESS_TEAM]) if (one) hidden.add(one);
  return { vars, secrets: of("secret_text").map(({ name }) => name) };
}

/** Puts up the version in this folder. It has no address until `theDomain`. Keys that are there stay. */
function deploy(vars) {
  const config = JSON.parse(readFileSync(join(here, "worker.json"), "utf8"));
  config.main = join(here, "worker/index.js");
  config.assets.directory = join(here, "pages");
  config.vars = { ...config.vars, ...vars };
  const file = join(work, "wrangler.json");
  writeFileSync(file, JSON.stringify(config));
  wrangler(["deploy", "-c", file, "--tag", version.commit.slice(0, 12)]);
  note(`yes  The version ${version.commit.slice(0, 12)} is up`);
}
const keep = (secrets) => wrangler(["secret", "bulk", "--name", APP], JSON.stringify(secrets));

// --- The address -----------------------------------------------------------------------------------------------------
async function theZone(host, question = "The address that the app gets for good, such as cozy.example.test:") {
  begin("The address");
  if (host) say(`   It is ${host} already, and stays.`);
  else host = typed(question, /^([a-z\d]([a-z\d-]*[a-z\d])?\.)+[a-z]{2,}$/i).toLowerCase();
  for (let n = 0; ; n++) {
    const zones = await must("look for the domain", MAY.zone, "GET", `/zones?per_page=50&account.id=${account}`);
    const zone = zones.find(({ name }) => host === name || host.endsWith(`.${name}`));
    if (zone?.status === "active") {
      hidden.add(host).add(zone.name);
      await must("see the domain's routes", MAY.routes, "GET", `/zones/${zone.id}/workers/routes`);
      say("   The domain is active in this account.");
      return { host, zone };
    }
    if (n === 0 && !zone) {
      const other = typed("This account has no such domain, or the key can't see it. Press Enter to wait for it, or type the address again:", /^(([a-z\d-]+\.)+[a-z]{2,})?$/i);
      if (other) { host = other.toLowerCase(); n = -1; continue; }
    }
    if (n === 0) say("   The domain isn't active here yet. This looks every 30 seconds, for up to 15 minutes.");
    if (n === 30) stop("The domain isn't active in this account yet. Run this again when Cloudflare has written that it is.");
    await wait(30_000);
  }
}

/** Leads the address to the Worker. Never takes it from something else: wrangler would, without asking. */
async function theDomain({ host, zone }) {
  const mine = async () => (await must("look at the Workers' domains", MAY.workers, "GET", "workers/domains")).find(({ hostname }) => hostname === host);
  let domain = await mine();
  if (domain && domain.service !== APP) stop("Another Worker has this address. Nothing was changed there.");
  if (!domain) {
    const { ok, why } = await ask("PUT", "workers/domains", { hostname: host, service: APP, zone_id: zone.id, zone_name: zone.name, enabled: true, previews_enabled: false });
    if (!ok) stop(`Cloudflare refused to lead the address to the Worker: ${why}\nIf it says that there is a DNS record: delete that one at Cloudflare, under the domain's DNS, and run this again.`);
    domain = await mine();
    await wait(10_000); // whoever asks for a new address too early may be told for half an hour that there is none
  }
  if (domain?.service !== APP || domain.enabled === false || domain.previews_enabled) stop("The address doesn't lead to the Worker as it should.");
}

// --- Signing in ------------------------------------------------------------------------------------------------------
/** "0h30m0s" as 1800. What isn't a time is NaN, which is equal to nothing. */
const seconds = (text) => (/^(\d+[hms])+$/.test(text) ? [...text.matchAll(/(\d+)([hms])/g)].reduce((sum, [, n, unit]) => sum + n * { h: 3600, m: 60, s: 1 }[unit], 0) : NaN);

/** Which of the wanted settings aren't there. Cloudflare may write a time in another way than we do. */
function differs(want, got, name = "") {
  if (Array.isArray(want)) {
    const all = got ?? [];
    return want.length === all.length && want.every((one) => all.some((other) => !differs(one, other).length)) ? [] : [name];
  }
  if (want && typeof want === "object") return Object.entries(want).flatMap(([part, value]) => differs(value, got?.[part], name ? `${name}.${part}` : part));
  if (want === false) return got ? [name] : [];
  if (/duration$/.test(name)) return seconds(got) === seconds(want) ? [] : [name];
  return String(want).toLowerCase() === String(got ?? "").toLowerCase() ? [] : [name];
}

/** The team, Google, and the switch for the second check. */
async function theTeam() {
  const read = () => must("read the team's settings", MAY.team, "GET", "access/organizations");
  const { created_at: _, updated_at: __, ...org } = await read();
  const team = /^([a-z\d-]+)\.cloudflareaccess\.com$/.exec(org.auth_domain)?.[1] ?? stop("The team at Access has an address of another kind than this knows.");
  hidden.add(team);

  const logins = await must("list the ways to sign in", MAY.team, "GET", "access/identity_providers");
  let google = logins.find(({ type }) => type === "google");
  if (!google || typed("Google is set up for signing in. Press Enter to keep it, or type new to enter another client:", /^(new)?$/)) {
    say(`   Signing in with Google needs a client at Google, of the type Web application. Audience: External, and published.
     Authorized JavaScript origin: https://${org.auth_domain}
     Authorized redirect URI:      https://${org.auth_domain}/cdn-cgi/access/callback`);
    browse("https://console.cloud.google.com/auth/clients");
    const client_id = typed("The client ID:", /^[\w-]+\.apps\.googleusercontent\.com$/);
    const client_secret = secret("Paste the client secret", /^[\w-]{16,100}$/);
    hidden.add(client_id).add(client_secret);
    const wanted = { name: "Google", type: "google", config: { client_id, client_secret } };
    const [method, path] = google ? ["PUT", `access/identity_providers/${google.id}`] : ["POST", "access/identity_providers"];
    const { id } = await must("set up Google", MAY.team, method, path, wanted);
    if (!google) remember({ google: id });
    google = { id };
  }

  // The shortest global session, and the second check at every sign-in. Only an application that asks for the check gets it.
  const allowed_authenticators = [...new Set([...(org.mfa_config?.allowed_authenticators ?? []), "biometrics", "security_key"])];
  const wanted = { session_duration: "15m", mfa_config: { allowed_authenticators, session_duration: "0m" } };
  const missing = (got) => {
    const skips = got.mfa_config?.amr_matching_session_duration; // a check at Google would count as the second one
    return [...differs(wanted, got), ...(skips && seconds(skips) !== 0 ? ["mfa_config.amr_matching_session_duration"] : [])];
  };
  if (missing(org).length) {
    // Only these two: Access refuses the team's settings when all of them are sent back. One by one shows which one it doesn't take.
    for (const part of [wanted, { mfa_config: wanted.mfa_config }, { session_duration: wanted.session_duration }]) {
      const { ok, why } = await ask("PATCH", "access/organizations", part);
      if (ok && part === wanted) break;
      if (!ok) note(`     Access refused ${Object.keys(part).join(" and ")}: ${why}`);
    }
  }
  // Whoever sets it by hand gets the same check of it. It doesn't go on without.
  for (let left; (left = missing(await read())).length; ) {
    say(`   These settings of the team aren't right yet: ${left.join(", ")}. Set them by hand, in OpenCozy's own account:
     Zero Trust > Access controls > Access settings.
     Set your global session duration: 15 minutes. Save.
     Allow multi-factor authentication (MFA): ${allowed_authenticators.length > 2 ? "also " : "only "}Biometrics and Security key.
     Authentication duration: Require every login. "Use identity provider MFA" stays off. Save.`);
    browse("https://one.dash.cloudflare.com/");
    if (typed("Press Enter when that is set, or type stop:", /^(stop)?$/)) stop(`Access doesn't have these settings of the team: ${left.join(", ")}. Nobody signs in like this.`);
  }
  note("yes  The second check is on, at every sign-in");
  return { team, google: google.id };
}

const people = (name, emails) => ({ name, decision: "allow", include: emails.map((email) => ({ email: { email } })), exclude: [], require: [] });

/** The rules at Access, exactly as cloud/README.md wants them, and read again afterwards. Anything else ends it here. While the app
 *  moves it has two addresses, the new one first. */
async function theRules({ hosts, google, parents, operator = parents[0] }) {
  const guard = (name, uris, session_duration, emails) => ({
    name, type: "self_hosted", domain: uris[0], destinations: uris.map((uri) => ({ type: "public", uri })),
    session_duration, allowed_idps: [google], auto_redirect_to_identity: true, app_launcher_visible: false,
    http_only_cookie_attribute: true, same_site_cookie_attribute: "lax", enable_binding_cookie: false,
    allow_authenticate_via_warp: false, options_preflight_bypass: false,
    mfa_config: { mfa_disabled: false, allowed_authenticators: ["biometrics", "security_key"], session_duration: "0m" },
    policies: [people(`${name}: exact addresses`, emails)],
  });
  const operatorHost = `${OPERATOR}.${subdomain}.workers.dev`;
  const wanted = [
    guard(APP, hosts.map((host) => `${host}/signin`), "0s", parents),
    guard(OPERATOR, [operatorHost], "30m", [operator]),
  ];
  const list = () => must("list the rules at Access", MAY.rules, "GET", "access/apps?per_page=100");
  const places = (rule) => [rule.domain, ...(rule.self_hosted_domains ?? []), ...(rule.destinations ?? []).map(({ uri }) => uri)].filter(Boolean).map((uri) => uri.split("/")[0]);
  const covers = (rule, one) => places(rule).some((pattern) => new RegExp(`^${RegExp.escape(pattern).replaceAll("\\*", ".*")}$`, "i").test(one));
  const isOurs = (rule, { name, domain }) => rule.name === name && (made.rules.includes(rule.id) || places(rule).every((one) => one === domain.split("/")[0]));

  const there = await list();
  const rest = there.filter((rule) => !wanted.some((one) => isOurs(rule, one)));
  const inTheWay = rest.filter((rule) => [...hosts, operatorHost].some((one) => covers(rule, one)) || rule.destinations?.some(({ type }) => /worker/.test(type)));
  if (inTheWay.length) stop(`Another rule at Access is about the same addresses: ${inTheWay.map(({ name }) => name).join(", ")}. Remove it there, and run this again.`);

  // Access's start page, where everybody adds their Face ID. It is off at first.
  const launcher = there.find(({ type }) => type === "app_launcher");
  if (!launcher?.policies?.length || made.rules.includes(launcher.id)) {
    const page = { type: "app_launcher", domain: `${team}.cloudflareaccess.com`, allowed_idps: [google], auto_redirect_to_identity: true, policies: [people("exact addresses", parents)] };
    const { id } = await must("turn on Access's start page", MAY.rules, launcher ? "PUT" : "POST", `access/apps${launcher ? `/${launcher.id}` : ""}`, page);
    if (!made.rules.includes(id)) remember({ rules: [...made.rules, id] });
  }

  const tags = [];
  for (const one of wanted) {
    const old = there.find((rule) => isOurs(rule, one));
    const { id } = await must(`make the rule ${one.name}`, MAY.rules, old ? "PUT" : "POST", `access/apps${old ? `/${old.id}` : ""}`, one);
    if (!made.rules.includes(id)) remember({ rules: [...made.rules, id] });
    const got = await must(`read the rule ${one.name}`, MAY.rules, "GET", `access/apps/${id}`);
    const other = differs(one, got);
    // What a policy says about these counts more than the application, and Managed OAuth answers without the login page.
    for (const { mfa_config, session_duration } of got.policies ?? []) {
      if (Object.values(mfa_config ?? {}).some(Boolean)) other.push(...differs(one.mfa_config, mfa_config, "policies.mfa_config"));
      if (session_duration) other.push(...differs(one.session_duration, session_duration, "policies.session_duration"));
    }
    if (got.oauth_configuration?.enabled) other.push("oauth_configuration");
    if (other.length || !got.aud) stop(`Access didn't take these settings of the rule ${one.name}: ${other.join(", ") || "aud"}. Nobody signs in like this.`);
    tags.push(got.aud);
  }
  note(`yes  The rules at Access are as they should be, for ${parents.length} exact address${parents.length > 1 ? "es" : ""}`);
  return { audience: tags[0], operatorAudience: tags[1] };
}
let team;

/** The rule of the operator, as an earlier run made it. */
async function theOperator() {
  const rule = (await must("list the rules at Access", MAY.rules, "GET", "access/apps?per_page=100")).find(({ name, domain }) => name === OPERATOR && domain === `${OPERATOR}.${subdomain}.workers.dev`);
  if (!rule) stop("The operator's rule at Access isn't there. Run node up.mjs first.");
  const email = rule.policies[0].include[0].email.email;
  hidden.add(email);
  return { audience: rule.aud, email };
}

// --- Storage and keys ------------------------------------------------------------------------------------------------
async function theBucket() {
  begin("Storage for the backups");
  const { status } = await ask("GET", `r2/buckets/${BUCKET}`);
  if (status === 404) await must("make the storage", MAY.r2, "POST", "r2/buckets", { name: BUCKET });
  const wanted = { id: "two-weeks", enabled: true, prefix: "", condition: { type: "Age", maxAgeSeconds: 14 * 86_400 } };
  const read = async () => (await must("read the storage's lock", MAY.r2, "GET", `r2/buckets/${BUCKET}/lock`)).rules ?? [];
  const right = (rules) => rules.some((rule) => !differs(wanted, rule).length);
  const rules = await read();
  if (!right(rules)) await must("lock the backups", MAY.r2, "PUT", `r2/buckets/${BUCKET}/lock`, { rules: [...rules.filter(({ id }) => id !== wanted.id), wanted] });
  if (!right(await read())) stop("The storage didn't take the rule that keeps each backup for 14 days.");
  const open = await must("see whether the storage is public", MAY.r2, "GET", `r2/buckets/${BUCKET}/domains/managed`);
  if (open.enabled) stop(`The storage ${BUCKET} is open to everybody. Turn off its public address at Cloudflare, and run this again.`);
  note("yes  Backups have a storage that isn't public, and nobody can delete one for 14 days");
}

/** The name under which a key is saved. The day is in it, so that a later one never replaces the one that opens older backups. */
const called = (name) => ["OpenCozy", name, made.day].filter(Boolean).join(" ");
const mark = (value) => createHash("sha256").update(value).digest("hex");
/** Asks for a key that was saved. The three look alike, so it has to be exactly that one. */
function savedKey(name, more = "", form = KEY) {
  for (;;) {
    const value = secret(`Copy ${called(name)} from your password manager and paste it${more}`, form);
    if (value && made.saved?.[name] && mark(value) !== made.saved[name]) { say(`   That isn't ${called(name)}. It may be another of the three.`); continue; }
    if (value) hidden.add(value);
    return value;
  }
}

/** Makes the keys that the Worker doesn't have, once the owner has shown that they are saved. Never a second one in silence. */
function theKeys(there) {
  begin("The app's own keys");
  const missing = KEYS.filter((name) => !there.includes(name));
  const keys = {};
  if (!missing.length) say("   They are there from an earlier run, and stay.");
  else if (!made.day) remember({ day: `${new Date().toLocaleDateString("en-CA")}${made.round ? ` no. ${made.round}` : ""}` });
  for (const name of missing) {
    if (made.saved?.[name]) {
      say(`   You saved ${called(name)} in an earlier run, and the app doesn't have it yet.`);
      keys[name] = savedKey(name, ", or only Enter to make a new one", /^([A-Za-z0-9+/]{43}=)?$/);
      if (keys[name]) continue;
    }
    const value = randomBytes(32).toString("base64");
    hidden.add(value);
    if (name === "SEAL_KEY") say("   SEAL_KEY is the important one: without it every backup is worthless, and nobody can make it again.");
    for (;;) {
      clipboard(value);
      say(`   It is on the clipboard now. Save it in your password manager, under the name: ${called(name)}`);
      typed("Press Enter when it is saved:", /^$/);
      clipboard(""); // so what comes back can only be the saved one
      if (secret("Now copy it from there and paste it here", /^.+$/) === value) break;
      say("   That isn't it, so it isn't saved right. Once more.");
    }
    keys[name] = value;
    remember({ saved: { ...made.saved, [name]: mark(value) } }); // so that a later run knows it again
    say(`   ${name} is saved.`);
  }
  return keys;
}

/** What Apple says to a notification for a device that doesn't exist, on the server for apps from Xcode. */
function tryApple({ APNS_KEY, APNS_KEY_ID, APNS_TEAM_ID, APNS_TOPIC }) {
  const part = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = `${part({ alg: "ES256", kid: APNS_KEY_ID })}.${part({ iss: APNS_TEAM_ID, iat: Math.floor(Date.now() / 1000) })}`;
  const proof = `${claims}.${sign("sha256", Buffer.from(claims), { key: APNS_KEY, dsaEncoding: "ieee-p1363" }).toString("base64url")}`;
  return new Promise((done) => {
    const session = connect("https://api.sandbox.push.apple.com");
    const end = (reason) => { session.destroy(); done(reason); };
    session.on("error", () => end("no answer"));
    const asked = session.request({
      ":method": "POST", ":path": `/3/device/${randomBytes(32).toString("hex")}`, authorization: `bearer ${proof}`,
      "apns-topic": APNS_TOPIC, "apns-push-type": "background", "apns-priority": "5",
    });
    asked.setTimeout(15_000, () => end("no answer"));
    asked.on("error", () => end("no answer"));
    let text = "";
    asked.setEncoding("utf8").on("data", (more) => { text += more; }).on("end", () => {
      try { end(JSON.parse(text).reason); } catch { end("no answer"); }
    });
    asked.end(JSON.stringify({ aps: { "content-available": 1 } }));
  });
}
const APPLE_SAYS = {
  InvalidProviderToken: "Apple doesn't know this key with this key ID and team ID.",
  BadEnvironmentKeyInToken: "This key is only for Production. The iPads get the app from Xcode, so it has to be one for Sandbox, or for both.",
  TopicDisallowed: "This key isn't for the app with this bundle ID.",
  "no answer": "Apple didn't answer.",
};

/** Apple's key for notifications, tried at Apple. Nothing if it is skipped. */
async function theApple() {
  begin("Apple's key for notifications");
  say("   An iPad needs them: without them it hears of given or ended time only while the app is open.");
  for (;;) {
    const path = typed("The path of the .p8 file (drag it here), or Enter to skip:", /^.*$/);
    if (!path) { note("open  Notifications are off. Later: node up.mjs apple"); return undefined; }
    const file = path.replace(/^(['"])(.*)\1$/, "$2").replace(/\\(.)/g, "$1").replace(/^~(?=\/)/, homedir());
    let APNS_KEY;
    try {
      APNS_KEY = readFileSync(file, "utf8").trim();
      if (createPrivateKey(APNS_KEY).asymmetricKeyDetails.namedCurve !== "prime256v1") throw new Error("another kind");
    } catch { say("   That isn't a key from Apple."); continue; }
    const inName = /AuthKey_([A-Z\d]{10})\.p8$/.exec(file)?.[1];
    const apple = {
      APNS_KEY,
      APNS_KEY_ID: typed(`The key's ID${inName ? ", or Enter for the one in the file's name" : ""}:`, inName ? /^([A-Z\d]{10})?$/ : /^[A-Z\d]{10}$/) || inName,
      APNS_TEAM_ID: typed("The team ID:", /^[A-Z\d]{10}$/),
      APNS_TOPIC: typed("The app's bundle ID:", /^[\w-]+(\.[\w-]+)+$/),
    };
    for (const one of Object.values(apple)) hidden.add(one);
    const said = await tryApple(apple);
    if (said === "BadDeviceToken") { note("yes  Apple takes the key for notifications, for apps from Xcode"); return apple; }
    say(`   ${APPLE_SAYS[said] ?? `Apple said ${said}.`} Take another key, or skip it.`);
  }
}

// --- From outside, without any key -----------------------------------------------------------------------------------
async function fromOutside(host) {
  begin("Is it up and guarded? This looks from outside, for up to two minutes");
  const script = /\/assets\/[\w.-]+\.js/.exec(readFileSync(join(here, "pages/index.html"), "utf8"))?.[0] ?? stop("The page in this folder is broken.");
  const look = (url, headers) => fetch(url, { headers: { "User-Agent": "opencozy-up", ...headers }, redirect: "manual", signal: AbortSignal.timeout(10_000) })
    .then(async (r) => ({ status: r.status, to: r.headers.get("Location"), text: await r.text() }), () => ({ status: 0, text: "" }));
  const atAccess = ({ status, to }) => status >= 300 && status < 400 && URL.parse(to)?.origin === `https://${team}.cloudflareaccess.com`;
  const noSession = ({ status, text }) => status === 401 && text.includes('"error"');
  const outside = `${APP}.${subdomain}.workers.dev`;
  const checks = [
    ["The front page is there", `https://${host}/`, ({ status, text }) => status === 200 && text.includes(script)],
    ["Without a session the Worker refuses", `https://${host}/api/today`, noSession],
    ["A made-up session is refused", `https://${host}/api/today`, noSession, { Cookie: "__Host-session=made-up" }],
    ["Signing in leads to our team at Access", `https://${host}/signin`, atAccess],
    ["The operator's address is guarded", `https://${OPERATOR}.${subdomain}.workers.dev/families`, (r) => atAccess(r) || [0, 404].includes(r.status)],
    ["There is no second address of the app", `https://${outside}/`, ({ text }) => !text.includes(script)],
  ];
  let left = checks;
  for (let n = 0; left.length && n < 24; n++) {
    if (n) await wait(5_000);
    const answers = await Promise.all(left.map(([, url, , headers]) => look(url, headers)));
    left = left.filter((one, at) => { one.saw = answers[at].status; return !one[2](answers[at]); });
  }
  for (const one of checks) note(left.includes(one) ? `NO   ${one[0]} (it answered ${one.saw})` : `yes  ${one[0]}`);
  const second = await must("look at the second address", MAY.workers, "GET", `workers/scripts/${APP}/subdomain`);
  const off = !second.enabled && !second.previews_enabled;
  note(`${off ? "yes" : "NO "}  workers.dev and preview addresses are off`);
  if (left.length || !off) stop("It isn't as it should be, so nobody signs in. A new address can take some minutes: run this again then.");
}

/** Has the owner sign in at Access and say what they see. Whoever has no family is told so by the Worker, so Access let them in. */
function signIn(which, page) {
  say(`   Signing in, the ${which} time. The page opens. It should ask for Touch ID, and then ${page}.`);
  browse(`https://${host}/signin`);
  const saw = typed("Did it do both? yes; or 1 if it didn't ask for Touch ID, 2 if it says that signing in didn't finish, 3 for anything else:", /^(yes|[123])$/);
  if (saw === "yes") return note(`yes  Signing in works, the ${which} time, with Touch ID`);
  const why = ["it didn't ask for Touch ID, and pairing an iPad needs a sign-in from the last 10 minutes", "the Worker refused what Access sent", "something else happened"][saw - 1];
  note(`NO   Signing in, the ${which} time: ${why}`);
  stop("Signing in doesn't work as it should, so nothing goes on. Copy the report into the chat.");
}
let host;

// --- The family ------------------------------------------------------------------------------------------------------
const plain = (name) => name.normalize("NFC").trim().toLowerCase();

/** Asks for the family. `ids.json` has the IDs under which the house knows some of the children. */
function theFamily(mine) {
  begin("The family");
  const file = join(here, "ids.json");
  if (!existsSync(file)) {
    say("   ids.json isn't in this folder. Without it, game sites at home stay blocked for the children.");
    if (typed("Type yes to go on without it:", /^(yes)?$/) !== "yes") stop("ids.json is missing. Put it into this folder.");
  }
  const ids = new Map(Object.entries(existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {}).map(([name, id]) => [plain(name), id]));
  if (![...ids.values()].every((id) => /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id))) stop("ids.json has something else than IDs in it.");
  const again = "Type yes if that is right, or Enter to type it all again:";
  for (;;) {
    const name = typed("The household's name:", NAME);
    const parents = [{ name: typed("Your first name:", NAME), email: mine }];
    for (let more; (more = typed("Another parent's first name, or Enter if that is all:", /^.{0,40}$/)); ) {
      parents.push({ name: more, email: typed("Their Google address:", EMAIL).toLowerCase() });
      hidden.add(parents.at(-1).email);
    }
    const children = [];
    for (let child; (child = typed("A child's first name, or Enter if that is all:", /^.{0,40}$/)); ) {
      const id = ids.get(plain(child));
      if (id) say("   Known to the house.");
      const color = typed("Their color: rose, sage, sky, butter, lilac, peach, teal or sand. Enter lets the app choose:", /^(rose|sage|sky|butter|lilac|peach|teal|sand)?$/);
      children.push({ ...(id && { id }), name: child, ...(color && { color }) });
    }
    const twice = new Set(children.map((one) => plain(one.name))).size < children.length || new Set(parents.map(({ email }) => email)).size < parents.length;
    if (twice || !children.length) { say("   A name or an address is there twice, or no child is. Once more."); continue; }
    say(`   ${name}: ${parents.map((one) => `${one.name} (${one.email})`).join(", ")}; ${children.map((one) => `${one.name}${one.id ? " (known to the house)" : ""}`).join(", ")}`);
    const missing = [...ids.keys()].filter((known) => !children.some((one) => plain(one.name) === known));
    if (missing.length) say(`   The house also knows ${missing.join(", ")}, and you didn't type that name.`);
    if (typed(again, /^(yes)?$/)) return { name, zone: "America/New_York", parents, children };
  }
}

/** Has operator/ask.mjs ask the app's objects. It signs the owner in, puts up its Worker and deletes it at the end. */
async function operate({ audience, email, objectKey }, questions) {
  say("   A browser opens in a moment: sign in there as the operator.");
  const child = spawn(process.execPath, [...process.execArgv, join(here, "operator/ask.mjs")], {
    stdio: ["pipe", "pipe", "inherit"], // cloudflared shows the address to open there, in case no browser does
    env: {
      ...env, CI: "1", OBJECT_KEY: objectKey, ACCESS_TEAM: team, OPERATOR_AUDIENCE: audience, OPERATOR_EMAIL: email,
      CLOUDFLARE_API_TOKEN: key, CLOUDFLARE_ACCOUNT_ID: account, WRANGLER_LOG_PATH: join(work, "log"), WRANGLER_SEND_METRICS: "false",
    },
  });
  child.stdin.on("error", () => {}); // it has ended, and `next` says so
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
  const ended = new Promise((done) => child.on("close", done));
  operating = { child, ended };
  let last = "";
  const next = async () => {
    const { done, value } = await lines.next();
    if (done) stop(hide(`The operator's part ended. ${last || "What it said is above."}`));
    if (value.startsWith("That didn't work: ")) last = value;
    return value;
  };
  /** Asks one thing and gives the answer. `named` hears of a new object at once, before anything is in it. */
  const tell = async (line, { family, named } = {}) => {
    child.stdin.write(`${line}\n`);
    for (;;) {
      const text = await next();
      const object = /^The new object is (\S+)$/.exec(text)?.[1];
      if (object) named?.(object);
      if (text.endsWith("Type the family's ID to go on.")) child.stdin.write(`${family}\n`);
      const [, status, json] = /^(\d{3})(?: (.*))?$/.exec(text) ?? [];
      if (!status) continue;
      if (status < 300) return json && JSON.parse(json);
      last = `The app answered ${text}`;
    }
  };
  const families = async () => {
    child.stdin.write("families\n");
    for (let text = ""; ; ) {
      text += await next();
      try { return JSON.parse(text); } catch { /* the rest is on the next lines */ }
    }
  };
  try {
    while (await next() !== "Ready.");
    return await questions({ tell, families });
  } finally {
    child.stdin.end();
    await ended;
    operating = undefined;
  }
}
let operating;

/** Makes the family, starts it, and backs it up. */
async function make({ tell, families }, family) {
  const there = await families();
  if (there.some(({ object }) => object !== made.object)) stop("Another family is here already, which this folder didn't make. Nothing was changed.");
  if (!made.family) {
    const file = join(work, "family.json");
    try {
      writeFileSync(file, JSON.stringify({ Make: family }), { mode: 0o600, flag: "wx" });
      // An object that was named before is asked again: it goes on where it stopped.
      const { household } = await tell(`${made.object ?? "new"} @${file}`, { named: (object) => remember({ object }) });
      remember({ family: household });
    } catch (stopped) {
      if (!/not_empty/.test(stopped.message)) throw stopped;
      remember({ family: there[0].household });
      stop("The family is there already, from the earlier run. Run this once more.");
    } finally {
      rmSync(file, { force: true });
    }
    note(`yes  The family is there: ${family.parents.length} parents, ${family.children.length} children`);
  }
  await tell(`${made.object} {"Started": true}`);
  note("yes  It has started");
  const backup = await tell(`${made.object} "BackUp"`);
  note("yes  It has its first backup");
  return backup;
}

/** Practices a restore: into another object, compared with the family, and erased. The family isn't touched. */
async function practice({ tell }, backup) {
  /** The app itself refuses to erase the object that a family is at home in. */
  const erase = async ({ rest }) => {
    if (made.copy === made.object) stop("The copy is the family itself.");
    await tell(`${made.copy} ${JSON.stringify({ Erase: { object: made.copy, rest } })}`);
    remember({ copy: undefined });
  };
  if (made.copy) {
    await erase(await tell(`${made.copy} "Holds"`).catch((stopped) => {
      if (/ 404/.test(stopped.message)) remember({ copy: undefined }); // nothing ever came into it
      throw stopped;
    }));
    say("   The copy from an earlier run is erased.");
  }
  const { rows } = await tell(`new ${JSON.stringify({ Restore: backup })}`, { family: made.family, named: (copy) => remember({ copy }) });
  const [home, other] = [await tell(`${made.object} "Holds"`), await tell(`${made.copy} "Holds"`)];
  const who = await tell(`${made.copy} "Who"`);
  const same = who.household === made.family && who.backup === backup && home.name === other.name && home.children === other.children && rows.child === home.children && rows.adult > 0;
  await erase(other);
  if (!same) stop("What came back isn't the same.");
}

// --- What this can do ------------------------------------------------------------------------------------------------
async function up() {
  await theKey();
  const before = await theWorker();
  const address = await theZone(before?.vars.HOST);
  host = address.host;

  begin("Who signs in");
  let google;
  ({ team, google } = await theTeam());
  let family;
  let parents = made.family && (await must("list the rules at Access", MAY.rules, "GET", "access/apps?per_page=100")).find(({ id, name }) => name === APP && made.rules.includes(id))?.policies[0].include.map(({ email }) => email.email);
  parents ||= [typed("Your Google address:", EMAIL).toLowerCase()];
  for (const one of parents) hidden.add(one);
  let tags = await theRules({ hosts: [host], google, parents });
  if (!made.enrolled) {
    say("   Now add your Touch ID: sign in on the page that opens, then Biometrics.");
    browse(`https://${team}.cloudflareaccess.com/AddMfaDevice`);
    typed("Press Enter when it is added:", /^$/);
    remember({ enrolled: true });
  }

  await theBucket();
  const keys = theKeys(before?.secrets ?? []);
  const apple = before?.secrets.includes("APNS_KEY") ? undefined : await theApple();

  begin("Putting it up");
  const { APNS_KEY, ...names } = apple ?? {};
  deploy({ ...before?.vars, HOST: host, ACCESS_TEAM: team, ACCESS_AUDIENCE: tags.audience, ...names });
  if (Object.keys(keys).length || APNS_KEY) keep({ ...keys, ...(APNS_KEY && { APNS_KEY }) });
  await theDomain(address);
  await fromOutside(host);

  let second;
  if (!made.family) {
    // After a run that ended while the family was made, it may be there already, and signing in opens the app.
    if (!made.object) {
      begin("Signing in, before any name is in it");
      const page = 'say "No adult here uses that Google account", because there is no family yet';
      signIn("first", page);
      signIn("second", page);
      second = Date.now();
    }
    family = theFamily(parents[0]);
    if (family.parents.length > 1) tags = await theRules({ hosts: [host], google, parents: family.parents.map(({ email }) => email) });
  }

  begin("Making the family");
  const objectKey = keys.OBJECT_KEY ?? savedKey("OBJECT_KEY");
  await operate({ audience: tags.operatorAudience, email: parents[0], objectKey }, async (operator) => {
    const backup = await make(operator, family);
    await practice(operator, backup).then(
      () => note("yes  The backup was brought back as a copy, it was the same, and the copy is gone"),
      (stopped) => {
        if (!(stopped instanceof Stopped)) throw stopped;
        note(`NO   Bringing the backup back didn't work: ${hide(stopped.message)}`);
      },
    );
  });
  if (existsSync(join(here, "ids.json"))) {
    rmSync(join(here, "ids.json"));
    say("   ids.json did its work, and is deleted from this folder.");
  }

  begin("Signing in as a parent");
  const rest = second ? second + 5 * 60_000 - Date.now() : 0;
  if (rest > 0) { say("   The third try has to come five minutes after the second. This waits."); await wait(rest); }
  signIn("third", "open the app");
  say(`
OpenCozy is up, at https://${host}
- On each phone that a parent signs in with, add Face ID first: https://${team}.cloudflareaccess.com/AddMfaDevice
- The keys for the house aren't made here. Make them in the app, under Connections.
- When everything is typed in: node up.mjs backup. The first one by itself comes only tomorrow night.
- After that, delete the key opencozy today: ${TOKENS}`);
}

/** The Worker that is up, for what changes or asks only that. */
async function running() {
  const worker = await theWorker() ?? stop("There is no OpenCozy in this account yet. Run node up.mjs first.");
  ({ HOST: host, ACCESS_TEAM: team } = worker.vars);
  return worker;
}

async function again() {
  await theKey(SWITCHES.slice(0, 1));
  const { vars } = await running();
  begin("Putting it up");
  deploy(vars);
  await fromOutside(host);
}

/** The same family at another address. The old one goes on until the new one leads to the Worker, and is guarded until it is gone. */
async function move() {
  await theKey([SWITCHES[0], SWITCHES[3]], "the old and the new domain");
  const { vars } = await running();
  const ours = async () => (await must("look at the Workers' domains", MAY.workers, "GET", "workers/domains")).filter(({ service }) => service === APP);
  const address = await theZone(undefined, "The new address of the app, such as cozy.example.test:");
  host = address.host;
  const old = (await ours()).filter(({ hostname }) => hostname !== host);
  for (const { hostname } of old) hidden.add(hostname);
  if (host === vars.HOST && !old.length) stop("That is its address already. Nothing was changed.");

  begin("Who signs in");
  const rule = (await must("list the rules at Access", MAY.rules, "GET", "access/apps?per_page=100")).find(({ name, aud }) => name === APP && aud === vars.ACCESS_AUDIENCE);
  if (!rule) stop("The rule at Access that this Worker trusts isn't there. Nothing was changed.");
  if (!made.rules.includes(rule.id)) remember({ rules: [...made.rules, rule.id] });
  const parents = rule.policies[0].include.map(({ email }) => email.email);
  for (const one of parents) hidden.add(one);
  const { email: operator } = await theOperator(); // from its own rule: the parents may come in any order
  const guarded = async (hosts) => {
    const { audience } = await theRules({ hosts, google: rule.allowed_idps[0], parents, operator });
    if (audience !== vars.ACCESS_AUDIENCE) stop("Access made another rule instead of changing this one. Nobody signs in like this.");
  };
  await guarded([host, ...old.map(({ hostname }) => hostname)]);
  await theDomain(address);

  begin("Putting it up");
  deploy({ ...vars, HOST: host });
  await fromOutside(host);
  begin("Signing in as a parent");
  say("   If this fails: node up.mjs move once more, with the old address, brings everything back.");
  signIn("first", "open the app");
  note("yes  The app is at its new address, with the same family");

  if (old.length) {
    begin("The old address");
    if (typed("Nobody lives there any more. Type yes to take it away, or Enter to do that another day:", /^(yes)?$/) !== "yes") return note("     The old address still leads to the Worker, which answers nobody there");
    for (const { id } of old) await must("remove the old address", MAY.workers, "DELETE", `workers/domains/${id}`);
    if ((await ours()).some(({ hostname }) => hostname !== host)) stop("The old address is still there.");
    await guarded([host]);
    note("yes  The old address is gone");
  }
  say(`
- Each parent signs in once more, at https://${host}
- Every iPad and wall screen that was paired at the old address has to be paired again.
- Now delete the key opencozy today: ${TOKENS}`);
}

async function appleLater() {
  await theKey(SWITCHES.slice(0, 1));
  const { vars } = await running();
  const apple = await theApple();
  if (!apple) return;
  const { APNS_KEY, ...names } = apple;
  begin("Putting it up");
  keep({ APNS_KEY });
  deploy({ ...vars, ...names });
  await fromOutside(host);
}

async function backup() {
  await theKey();
  await running();
  begin("A backup of the family");
  const { audience, email } = await theOperator();
  const objectKey = savedKey("OBJECT_KEY");
  await operate({ audience, email, objectKey }, async ({ tell, families }) => {
    for (const { object, started } of await families()) if (started) await tell(`${object} "BackUp"`);
      else stop("The family hasn't started. Run node up.mjs first.");
  });
  note("yes  The family has a new backup");
  say(`   Now delete the key opencozy today: ${TOKENS}`);
}

/** Only what this made. A family goes only if its name is typed. The backups stay in any case. */
async function away() {
  await theKey();
  const worker = await theWorker();
  begin("Taking it away");
  if (made.family && !worker?.secrets.includes("OBJECT_KEY")) stop("A family was made here, but the Worker isn't as this left it, so this can't look at it. Nothing was removed.");
  if (worker?.secrets.includes("OBJECT_KEY")) { // without that key no family can be there
    ({ HOST: host, ACCESS_TEAM: team } = worker.vars);
    const { audience, email } = await theOperator();
    const objectKey = savedKey("OBJECT_KEY");
    const names = await operate({ audience, email, objectKey }, async ({ tell, families }) => {
      const found = [];
      for (const { object } of await families()) found.push((await tell(`${object} "Holds"`)).name);
      return found;
    });
    if (names.length > 1) stop("More than one family is here. Nothing was removed.");
    if (names.length && plain(typed("A FAMILY IS HERE. All that they have in it would be gone for good. Type the household's name to go on:", /^.*$/)) !== plain(names[0])) stop("That isn't its name. Nothing was removed.");
  }
  if (typed(`Type yes to delete the Worker ${APP} with all of its data, its address, and what this made at Access:`, /^(yes)?$/) !== "yes") stop("Nothing was removed.");
  if (worker) {
    for (const { id, service } of await must("look at the Workers' domains", MAY.workers, "GET", "workers/domains")) if (service === APP) await must("remove the address", MAY.workers, "DELETE", `workers/domains/${id}`);
    await must("delete the Worker", MAY.workers, "DELETE", `workers/scripts/${APP}?force=true`);
  }
  for (const { id } of await must("list the rules at Access", MAY.rules, "GET", "access/apps?per_page=100")) if (made.rules.includes(id)) await must("remove a rule", MAY.rules, "DELETE", `access/apps/${id}`);
  if (made.google) await must("remove Google", MAY.team, "DELETE", `access/identity_providers/${made.google}`);
  const round = (made.round ?? 1) + 1; // the next keys get other names, or the one that opens these backups would be replaced
  rmSync(place, { force: true });
  for (const one of Object.keys(made)) delete made[one];
  remember({ rules: [], round });
  note(`yes  The Worker and its rules are gone. The storage ${BUCKET} with the backups stays. Only the SEAL_KEY that you saved opens them, so keep it`);
}

// --- Start -----------------------------------------------------------------------------------------------------------
const doing = { up, again, move, apple: appleLater, backup, away }[process.argv[2] ?? "up"];
let version;
function theTools() {
  begin("The tools. This changes nothing");
  if (!doing) stop("node up.mjs, or with backup, apple, again, move or away.");
  if (Number(process.versions.node.split(".")[0]) < 24) stop(`This needs Node 24 or newer (brew upgrade node). This is ${process.version}.`);
  if (spawnSync("cloudflared", ["--version"], { stdio: "ignore" }).status !== 0) stop("cloudflared is missing: brew install cloudflared");
  if (!existsSync(join(here, "version.json"))) stop("This isn't a prepared folder. cloud/first/prepare.mjs makes one.");
  version = JSON.parse(readFileSync(join(here, "version.json"), "utf8"));
  if (digest(here) !== version.digest) stop("The folder isn't complete, or something in it was changed. Copy it again.");
  const { status } = spawnSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund", "--loglevel=error"], { cwd: here, env, stdio: ["ignore", "ignore", "inherit"] });
  if (status !== 0) stop("The tools didn't arrive. Is the Mac online?");
  say(`   All there. This is the version ${version.commit.slice(0, 12)}.`);
}

/** Ctrl-C, a closed window or an end from elsewhere. operator/ask.mjs deletes its Worker first, and what waits for it ends then. */
for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, async () => {
  if (signal !== "SIGINT") operating?.child.kill(signal); // Ctrl-C goes to it too
  await operating?.ended;
  finish("Ended by hand.");
  process.exit(130);
});
process.stdout.on("error", () => {}); // the window is gone
let over = false;
function finish(why) {
  if (over) return;
  over = true;
  if (why) report.push(`STOPPED: ${hide(why)}`);
  if (report.length) say(`\n${"=".repeat(20)} Copy from here into the chat. There is no key, name or address in it.\n\n${hide(report.join("\n"))}\n\n${"=".repeat(20)} to here.`);
}
try {
  theTools();
  await doing();
  finish();
} catch (stopped) {
  if (!(stopped instanceof Stopped)) { finish("Something this doesn't know went wrong."); throw stopped; }
  say(`\nSTOPPED: ${stopped.message}\nRun the same again when that is solved: it goes on from there.`);
  finish(stopped.message);
  process.exitCode = 1;
}
