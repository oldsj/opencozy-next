// Asks the app's objects something: `node operator/ask.mjs`, then one question per line. It deploys
// `worker.js` for that, has the operator sign in at Cloudflare Access, and deletes the Worker at the end, whatever
// happens. README.md, "The operator", has the questions.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { issuerOf, MINUTES } from "./access.js";

const SIGN_IN_MINUTES = 5;
const run = promisify(execFile);
const here = (path) => fileURLToPath(new URL(path, import.meta.url));

/** Nothing can be asked any more. What was asked last reached no object. */
class Over extends Error {}

/** `deploy` gives the Worker's address and a function that sends it a request, `signIn` a token from Access for that
 *  address. After a refusal the rest isn't asked, unless somebody sits there and can decide (`goOn`). */
export async function operate({ lines, say, team, deploy, signIn, remove, goOn = false, minutes = MINUTES, patience = 120_000 }) {
  const typed = lines[Symbol.asyncIterator]();
  const next = async () => (await typed.next()).value?.trim();
  await remove({ leftOver: true });
  try {
    const until = Date.now() + minutes * 60_000;
    const { url, send } = await deploy({ UNTIL: until });
    // It never follows a redirect, because the token would go along.
    const request = (path, body, headers) =>
      send(path, { ...(body !== undefined && { method: "POST", body }), redirect: "manual", headers: { "X-Operator": "ask", ...headers } });
    await guarded(() => request("/families"), { url, team, patience });
    const token = await signIn(url);
    const ask = async (path, body) => {
      const answer = await request(path, body, { "cf-access-token": token });
      // Access shows its login page again, or the Worker refuses.
      if (loginPage(answer) || answer.status === 401) {
        throw new Over(`${Date.now() < until ? "Your sign-in at Access has ended" : `The ${minutes} minutes are over`}, so that wasn't asked. Start again to go on.`);
      }
      if (!answer.ok) throw new Error(`it answered ${answer.status}`);
      return answer.json();
    };
    for (const end = Date.now() + patience; ; await wait(1_000)) {
      const error = await ask("/families").then(() => undefined, (error) => error);
      if (!error) break; // what was deployed takes a moment to be everywhere
      if (Date.now() < end) continue;
      if (!(error instanceof Over)) throw new Error("The operator's Worker doesn't answer. Is OBJECT_KEY the app's?");
      throw new Error(`You signed in, but the operator's Worker doesn't let you in. OPERATOR_AUDIENCE and OPERATOR_EMAIL have to be what Access has, and the session there at most ${MINUTES} minutes.`);
    }
    say("Ready.");
    for (let line; (line = await next()) !== undefined; ) {
      if (line === "") continue;
      const good = await question(line, { ask, next, say }).catch((error) => {
        if (error instanceof Over) throw error;
        say(`That didn't work: ${error.message}`);
      });
      if (!good && !goOn) throw new Error("Stopped there.");
    }
  } finally {
    await remove({ leftOver: false });
  }
}

/** Where Access's login page is, if this is the way there and not an answer. The Worker itself sends nobody anywhere. */
const loginPage = ({ status, headers }) => (status >= 300 && status < 400 ? (URL.parse(headers.get("Location"))?.origin ?? "nowhere") : undefined);

/** Waits until Access stands in front of the Worker. Before that nobody signs in, and no token goes there. */
async function guarded(ask, { url, team, patience }) {
  for (const end = Date.now() + patience; ; await wait(1_000)) {
    const answer = await ask().catch(() => undefined);
    const page = answer && loginPage(answer);
    if (page === issuerOf(team)) return;
    if (page) throw new Error(`${url} leads to ${page} and not to the login page of ACCESS_TEAM.`);
    // The Worker itself refused, so the request came through to it.
    if (answer?.status === 401) throw new Error(`Access doesn't stand in front of ${url}, so nobody gets in. It needs an application for exactly this address: README.md, "The operator".`);
    if (Date.now() > end) throw new Error(`Nothing answers at ${url}.`);
  }
}

/** What is wrong with the settings, if anything is. */
export function wrong({ OBJECT_KEY = "", ACCESS_TEAM = "", OPERATOR_AUDIENCE = "", OPERATOR_EMAIL = "" }) {
  if (Buffer.from(OBJECT_KEY, "base64").length !== 32) return "OBJECT_KEY has to be the app's own: 32 bytes in base64.";
  if (!/^[a-z\d-]+$/.test(ACCESS_TEAM)) return "ACCESS_TEAM has to be the team's name at Access, as the app has it.";
  if (!/^\S+$/.test(OPERATOR_AUDIENCE)) return "OPERATOR_AUDIENCE has to be the audience tag of the operator's own application at Access.";
  if (!/^[!-~]+@[!-~]+$/.test(OPERATOR_EMAIL)) return "OPERATOR_EMAIL has to be the address with which the operator signs in at Access.";
  return undefined;
}

/** Asks it, and says whether it went well. */
async function question(line, { ask, next, say }) {
  if (["families", "backups"].includes(line)) {
    const found = await ask(`/${line}`);
    say(JSON.stringify(found.Homes ?? found, null, 2));
    return true;
  }
  const [, where, what] = /^(\S+)\s+(.+)$/.exec(line) ?? [];
  if (!what) throw new Error('write "families", "backups", or an object and what to ask it.');
  const [, trying, file] = /^(try-)?import\s+@(.+)$/.exec(what) ?? [];
  const from = file ?? (what.startsWith("@") ? what.slice(1) : undefined);
  const body = from === undefined ? what : await privately(from);
  const call = file === undefined ? read(body) : { Import: !trying };
  const object = where === "new" ? randomUUID() : where;
  if (where === "new") say(`The new object is ${object}`);
  const warning = await careful(call, () => ask(`/ask/${object}`, '"Who"'));
  if (warning) {
    say(`${warning.says} Type the family's ID to go on.`);
    if ((await next()) !== warning.family) throw new Error("that isn't its ID. Nothing was changed.");
  }
  const path = file === undefined ? `/ask/${object}` : `/import/${object}/${trying ? "try" : "keep"}`;
  const { status, json } = await ask(path, body);
  say(`${status}${json ? ` ${json}` : ""}`);
  if (call === "Holds" && status === 200) {
    const held = JSON.parse(json);
    if (!held.rest) say("It isn't resting, so it can't be erased.");
    else if (!held.home?.changed) say("No other object says that it is this family's home, so this one can't be erased now.");
    else {
      const why = newer(held);
      if (why) say(`CAREFUL: ${why}`);
      say(`To erase all of that for good: ${object} ${JSON.stringify({ Erase: { object, rest: held.rest } })}`);
    }
  }
  return status < 300;
}

const date = (time) => new Date(time).toLocaleString("en-US", { dateStyle: "full", timeStyle: "long" });
const madeAt = (backup) => backup.split("/")[1];

/** Says so if a copy may have something that the family's home, which would stay, hasn't. */
function newer({ changed, backup, home }) {
  if (changed > home.changed) return `this one is newer. It last changed on ${date(changed)}, and the home that would stay on ${date(home.changed)}.`;
  // One that was filled later than the home came from it.
  const before = (backup ?? "") < (home.backup ?? "");
  if (before && changed > madeAt(home.backup)) return `this one last changed on ${date(changed)}, and the home that would stay was filled from the backup of ${date(madeAt(home.backup))}. What came between may be only here.`;
  return undefined;
}

/** What nobody can simply undo, or what lets somebody in, is shown once more, with the family that it is about. */
async function careful(call, who) {
  const when = (backup) => date(madeAt(backup));
  if (call.Restore) return { family: call.Restore.split("/")[0], says: `This brings back family ${call.Restore.split("/")[0]} as it was on ${when(call.Restore)}.` };
  if (!call.TakeOver && !call.Import && !call.AddParent && call.Started !== false) return undefined;
  const { status, json } = await who();
  if (status !== 200) throw new Error("there is no family in that object.");
  const { household: family, backup } = JSON.parse(json);
  const from = backup ? `which was filled with the backup from ${when(backup)}` : "which was never filled with a backup";
  if (call.Import) return { family, says: `Family ${family} gets what is in the file, once. It is in this object, ${from}.` };
  if (call.AddParent) return { family, says: `Family ${family} gets one more parent, who can do everything there. Those who are there hear of it.` };
  if (!call.TakeOver) return { family, says: `Family ${family} goes back to the app from before. What it did here stays in this object, ${from}.` };
  return { family, says: `Family ${family} is in this object from now on, ${from}. What came later elsewhere is lost. Look at the children and their devices then: whoever was archived since is back, and a device is with the child who had it.` };
}

function read(text) {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error("that isn't JSON."); // the error would quote it
  }
}

/** Real names are in there, so it can't lie where somebody could commit it. */
export async function privately(path) {
  return readFile(await outside(path), "utf8");
}

/** Where this really is, if that isn't in a Git repository. */
export async function outside(path) {
  const place = await realpath(path);
  let git = !relative(await realpath(here("../..")), place).startsWith("..");
  for (let folder = place; !git && folder !== dirname(folder); folder = dirname(folder)) git = existsSync(join(folder, ".git"));
  if (git) throw new Error("that is in a Git repository. Put it somewhere else.");
  return place;
}

/** `folder` is this run's own, for wrangler's report and for all that cloudflared keeps, Access's tokens too. */
async function main(folder) {
  const { OBJECT_KEY, OPERATOR_EMAIL, CLOUDFLARE_API_TOKEN, ...env } = process.env;
  const { ACCESS_TEAM, OPERATOR_AUDIENCE } = env;
  const stop = new AbortController();
  // cloudflared keeps its files in HOME. The browser that it opens gets the user's own back, or it may not find
  // the key to its cookies.
  const opener = process.platform === "darwin" ? "open" : "xdg-open";
  await writeFile(join(folder, opener), `#!/bin/sh\nexec /usr/bin/env HOME="$OWN_HOME" PATH="$OWN_PATH" ${opener} "$@"\n`, { mode: 0o700 });
  const moved = { ...env, HOME: folder, PATH: `${folder}:${env.PATH}`, OWN_HOME: env.HOME, OWN_PATH: env.PATH };
  const cloudflared = (...args) => run("cloudflared", args, { env: moved, signal: stop.signal, timeout: SIGN_IN_MINUTES * 60_000, killSignal: "SIGKILL" });
  const missing = () => cloudflared("--version").then(() => undefined, () => "Install cloudflared, Cloudflare's program for signing in (on a Mac: brew install cloudflared).");
  const problem = wrong(process.env) ?? (await missing());
  if (problem) throw new Error(`${problem} Nothing was deployed.`);
  const settings = ["--config", here("wrangler.jsonc")];
  const report = join(folder, "report");
  const wrangler = (args, input = "") => {
    const done = run(here("../node_modules/.bin/wrangler"), [...args, ...settings], { cwd: here(".."), env: { ...env, CLOUDFLARE_API_TOKEN, WRANGLER_OUTPUT_FILE_PATH: report } });
    done.child.stdin.on("error", () => {}).end(input); // if it ended before it read that, `done` says why
    return done;
  };
  const deploy = async (vars) => {
    await wrangler(["deploy", ...Object.entries(vars).flatMap(([name, value]) => ["--var", `${name}:${value}`])]);
    // Not as arguments, which others on this computer can see.
    await wrangler(["secret", "bulk"], JSON.stringify({ OBJECT_KEY, ACCESS_TEAM, OPERATOR_AUDIENCE, OPERATOR_EMAIL }));
    const url = /https:\/\/[\w.-]+\.workers\.dev/.exec(await readFile(report, "utf8"))?.[0];
    if (!url) throw new Error("It has no address: the account needs a workers.dev subdomain.");
    // On workers.dev Cloudflare refuses some programs that don't say what they are.
    const send = (path, { headers, ...options }) => fetch(url + path, { ...options, headers: { "User-Agent": "opencozy-operator", ...headers } });
    return { url, send };
  };
  /** cloudflared opens a browser, waits for the token and hands it over. */
  const signIn = async (url) => {
    const login = cloudflared("access", "login", url);
    login.child.stderr.pipe(process.stderr); // the address to open, if no browser did
    const { stdout, killed } = await login.then(() => cloudflared("access", "token", `--app=${url}`)).catch(({ killed }) => ({ killed }));
    if (killed) throw new Error(`Nobody signed in at Access within ${SIGN_IN_MINUTES} minutes. Start again when you can.`);
    if (!stdout) throw new Error("Nobody signed in at Access.");
    return stdout.trim();
  };
  const remove = async ({ leftOver }) => {
    const gone = () => wrangler(["delete", "--force"]);
    try {
      // A second Ctrl-C ends the first try too.
      await gone().catch((error) => (leftOver ? Promise.reject(error) : gone()));
      console.log(leftOver ? "One was left from an earlier time. It is deleted." : "Deleted.");
    } catch (error) {
      if (/code: (10007|10090)/.test(`${error.stdout}${error.stderr}`)) return; // there is none
      const why = error.stderr || error.message;
      const by = `Delete it by hand: npx wrangler delete ${settings.join(" ")}`;
      throw new Error(leftOver ? `Couldn't look for one that was left.\n${why}` : `IT MAY STILL BE THERE. It answers nobody but you, and after ${MINUTES} minutes nobody at all. ${by}\n${why}`);
    }
  };
  const input = createInterface({ input: process.stdin });
  const lines = input[Symbol.asyncIterator](); // from now on, or it loses what comes while it deploys
  // It ends in order, because what is deployed has to go again.
  const end = () => {
    input.close();
    stop.abort();
  };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, end);
  // The same when nobody reads any more what it says. Without this Node would end at once.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", end);
  const done = operate({ lines, say: console.log, team: ACCESS_TEAM, deploy, signIn, remove, goOn: process.stdin.isTTY });
  await done.finally(() => input.close()); // or it waits for somebody to type more
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const folder = await mkdtemp(join(tmpdir(), "opencozy-operator-"));
  try {
    await main(folder);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
