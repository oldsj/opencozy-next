// How up.mjs asks the owner something, opens a page, uses the clipboard and knows its folder.
import { execFileSync, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

/** It can't go on. The text says what to do, and running it again goes on from there. */
export class Stopped extends Error {}

const read = (how, question) => {
  process.stdout.write(question);
  try {
    // bash's own `read`, because it can hide what is pasted. The answer comes through a pipe, never as an argument.
    return execFileSync("/bin/bash", ["-c", `IFS= read ${how} text && printf %s "$text"`], { stdio: ["inherit", "pipe", "inherit"], encoding: "utf8" }).trim();
  } catch {
    throw new Stopped("Ended by hand.");
  }
};

/** An answer that may be seen, asked again until it has this form. */
export function typed(question, form) {
  for (;;) {
    const text = read("-r", `   ${question} `);
    if (form.test(text)) return text;
    console.log("   That doesn't look right. Once more.");
  }
}

/** A key: never shown, and gone from the clipboard afterwards. */
export function secret(question, form) {
  for (;;) {
    const text = read("-rs", `   ${question} (you won't see it), then Enter: `);
    console.log();
    clipboard("");
    if (form.test(text)) return text;
    console.log("   That doesn't look like one. Copy it again.");
  }
}

/** Puts this on the clipboard, or empties it. */
export function clipboard(text) {
  const { status } = spawnSync("pbcopy", { input: text });
  if (status !== 0) throw new Stopped("The clipboard doesn't work (pbcopy). This has to run on a Mac.");
}

/** Opens a page in the browser. Its address is shown too, in case none opens. */
export function browse(url) {
  console.log(`   ${url}`);
  spawnSync("open", [url], { stdio: "ignore" });
}

/** What the folder was made with. The same again shows that the copy is complete and nobody changed it. */
export function digest(folder) {
  const parts = ["up.mjs", "tools.mjs", "package.json", "package-lock.json", "worker.json", "worker", "pages", "operator"];
  const files = readdirSync(folder, { recursive: true, withFileTypes: true })
    .filter((one) => one.isFile() && one.name !== ".DS_Store") // the Finder makes those
    .map((one) => relative(folder, join(one.parentPath, one.name)))
    .filter((path) => parts.includes(path.split("/")[0]))
    .sort();
  const all = createHash("sha256");
  for (const path of files) all.update(`${path}\n${createHash("sha256").update(readFileSync(join(folder, path))).digest("hex")}\n`);
  return all.digest("hex");
}
