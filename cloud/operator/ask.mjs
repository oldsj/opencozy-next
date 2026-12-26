// Asks the app's objects something: `node operator/ask.mjs`, then one question per line. It deploys
// `worker.js` for that, with a key made for this one time, and deletes it at the end, whatever happens.
// README.md, "The operator", has the questions.
import { execFile } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { createInterface } from "node:readline";
import { setTimeout as wait } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

const MINUTES = 30;
const run = promisify(execFile);
const here = (path) => fileURLToPath(new URL(path, import.meta.url));

/** `deploy` gives a function that sends a request to the Worker. After a refusal the rest isn't asked, unless
 *  somebody sits there and can decide (`goOn`). */
export async function operate({ lines, say, deploy, remove, goOn = false, minutes = MINUTES, patience = 120_000 }) {
  // It is here and in the requests' headers, and nowhere else. Cloudflare gets its hash.
  const key = randomBytes(32).toString("base64url");
  const typed = lines[Symbol.asyncIterator]();
  const next = async () => (await typed.next()).value?.trim();
  await remove({ leftOver: true });
  try {
    const send = await deploy({ KEY_HASH: createHash("sha256").update(key).digest("hex"), UNTIL: Date.now() + minutes * 60_000 });
    const ask = async (path, body) => {
      const answer = await send(path, { ...(body !== undefined && { method: "POST", body }), headers: { Authorization: key } });
      if (!answer.ok) throw new Error(`it answered ${answer.status}`);
      return answer.json();
    };
    for (const end = Date.now() + patience; ; await wait(1_000)) {
      if (await ask("/families").catch(() => undefined)) break; // a new address takes a moment
      if (Date.now() > end) throw new Error("The operator's Worker doesn't answer. Is OBJECT_KEY the app's?");
    }
    say("Ready.");
    for (let line; (line = await next()) !== undefined; ) {
      if (line === "") continue;
      const good = await question(line, { ask, next, say }).catch((error) => {
        say(`That didn't work: ${error.message}`);
      });
      if (!good && !goOn) throw new Error("Stopped there.");
    }
  } finally {
    await remove({ leftOver: false });
  }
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

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (Buffer.from(process.env.OBJECT_KEY ?? "", "base64").length !== 32) {
    console.error("OBJECT_KEY has to be the app's own: 32 bytes in base64. Nothing was deployed.");
    process.exit(1);
  }
  const settings = ["--config", here("wrangler.jsonc")];
  const report = join(await mkdtemp(join(tmpdir(), "opencozy-operator-")), "report");
  const { OBJECT_KEY, ...env } = process.env;
  const wrangler = (args, input = "") => {
    const done = run(here("../node_modules/.bin/wrangler"), [...args, ...settings], { cwd: here(".."), env: { ...env, WRANGLER_OUTPUT_FILE_PATH: report } });
    done.child.stdin.on("error", () => {}).end(input); // if it ended before it read that, `done` says why
    return done;
  };
  const deploy = async (vars) => {
    await wrangler(["deploy", ...Object.entries(vars).flatMap(([name, value]) => ["--var", `${name}:${value}`])]);
    await wrangler(["secret", "bulk"], JSON.stringify({ OBJECT_KEY })); // not as an argument, which others on this computer can see
    const url = /https:\/\/[\w.-]+\.workers\.dev/.exec(await readFile(report, "utf8"))?.[0];
    if (!url) throw new Error("It has no address: the account needs a workers.dev subdomain.");
    return (path, options) => fetch(url + path, options);
  };
  const remove = async ({ leftOver }) => {
    try {
      await wrangler(["delete", "--force"]);
      console.log(leftOver ? "One was left from an earlier time. It is deleted." : "Deleted.");
    } catch (error) {
      if (/code: (10007|10090)/.test(`${error.stdout}${error.stderr}`)) return; // there is none
      const why = error.stderr || error.message;
      const by = `Delete it by hand: npx wrangler delete ${settings.join(" ")}`;
      throw new Error(leftOver ? `Couldn't look for one that was left.\n${why}` : `IT MAY STILL BE THERE. It answers nobody without the key, and after ${MINUTES} minutes nobody at all. ${by}\n${why}`);
    }
  };
  const input = createInterface({ input: process.stdin });
  const lines = input[Symbol.asyncIterator](); // from now on, or it loses what comes while it deploys
  // It ends in order, because what is deployed has to go again.
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.on(signal, () => input.close());
  await operate({ lines, say: console.log, deploy, remove, goOn: process.stdin.isTTY }).catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
