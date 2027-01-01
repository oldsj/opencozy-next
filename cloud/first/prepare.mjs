// Makes the folder that up.mjs runs from, on a computer with Rust and pnpm: node cloud/first/prepare.mjs FOLDER
//
// The owner's Mac has neither, so the Worker and the web app go there built, from a commit without changes. BUILDER is a
// command that runs the text after it on another computer and brings the two results back. Without it they are built here.
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { digest } from "./tools.mjs";

const root = resolve(import.meta.dirname, "../..");
const cloud = join(root, "cloud");
const built = { worker: join(cloud, "crates/worker/build"), pages: join(root, "web/dist") };

/** Puts everything into the folder. What is private there (`ids.json`, `.private`) stays. */
export async function gather(folder, { commit, worker = built.worker, pages = built.pages }) {
  const { experimental_readRawConfig } = await import("wrangler");
  const { build: _, $schema: __, ...config } = experimental_readRawConfig({ config: join(cloud, "wrangler.jsonc") }).rawConfig;
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  for (const part of ["worker", "pages", "operator"]) rmSync(join(folder, part), { recursive: true, force: true });
  for (const file of ["up.mjs", "tools.mjs"]) cpSync(join(import.meta.dirname, file), join(folder, file));
  for (const file of ["package.json", "package-lock.json"]) cpSync(join(cloud, file), join(folder, file));
  for (const file of ["ask.mjs", "access.js", "signed.js", "worker.js", "wrangler.jsonc"]) cpSync(join(cloud, "operator", file), join(folder, "operator", file));
  for (const file of readdirSync(worker).filter((name) => /\.(js|wasm)$/.test(name))) cpSync(join(worker, file), join(folder, "worker", file));
  cpSync(pages, join(folder, "pages"), { recursive: true });
  writeFileSync(join(folder, "worker.json"), JSON.stringify(config, null, 2));
  writeFileSync(join(folder, "version.json"), JSON.stringify({ commit, digest: digest(folder) }, null, 2));
}

if (process.argv[1] === import.meta.filename) {
  const [folder] = process.argv.slice(2);
  if (!folder) throw new Error("node cloud/first/prepare.mjs FOLDER");
  const git = (...args) => execFileSync("git", args, { cwd: root, encoding: "utf8" }).trim();
  if (git("status", "--porcelain")) throw new Error("There are changes that aren't committed.");
  const commit = git("rev-parse", "HEAD");
  for (const one of Object.values(built)) rmSync(one, { recursive: true, force: true });
  const command = `set -e
    pnpm=$(command -v pnpm || echo npx -y "$(node -p 'require("./web/package.json").packageManager.split("+")[0]')")
    (cd web && $pnpm install --frozen-lockfile && $pnpm build)
    cd cloud/crates/worker && worker-build --release`;
  const [builder, ...args] = process.env.BUILDER?.split(" ") ?? ["nice", "-n", "15", "bash", "-c"];
  execFileSync(builder, [...args, command], { cwd: root, stdio: "inherit" });
  for (const one of Object.values(built)) if (!existsSync(one)) throw new Error(`Nothing was built in ${one}`);
  if (!existsSync(join(cloud, "node_modules"))) execFileSync("npm", ["ci", "--ignore-scripts", "--no-audit", "--no-fund"], { cwd: cloud, stdio: "inherit" });
  await gather(resolve(folder), { commit });
  if (git("status", "--porcelain")) throw new Error("The build changed files of the repository, so this isn't that commit.");
  console.log(`Ready in ${resolve(folder)}: ${commit}`);
  const ids = join(resolve(folder), "ids.json");
  console.log(existsSync(ids) ? "ids.json is in it." : `ids.json is still missing: ${ids}, as {"a child's name in lower case": "the ID under which the house knows them"}`);
}
