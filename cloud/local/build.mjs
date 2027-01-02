// Builds the two Workers that the tests ask, side by side: the one with what only tests may do, and the one that
// would ship. Both are built quickly, with the same code but less work on size and speed. CI builds the second one
// exactly as it ships.
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const cwd = fileURLToPath(new URL("../crates/worker", import.meta.url));
const quick = { CARGO_PROFILE_RELEASE_LTO: "off", CARGO_PROFILE_RELEASE_CODEGEN_UNITS: "16", CARGO_PROFILE_RELEASE_OPT_LEVEL: "1" };

/** Where the Worker that would ship is, for the test that asks it. */
export const closed = process.env.CI ? "crates/worker/build/index.js" : "crates/worker/build-closed/index.js";

const build = (args, env) =>
  new Promise((done, failed) => {
    const made = spawn("worker-build", ["--release", ...args], { cwd, env: { ...process.env, ...env }, stdio: "inherit" });
    made.on("error", failed);
    made.on("exit", (code) => (code === 0 ? done() : failed(new Error(`worker-build ${args.join(" ")}: ${code}`))));
  });
// A folder of its own for each: in the same one they would wait for each other.
const target = (name) => ({ ...quick, CARGO_TARGET_DIR: fileURLToPath(new URL(`../target/${name}`, import.meta.url)) });

if (process.argv[1] === import.meta.filename) {
  await Promise.all([
    build(["--out-dir", "build-local", ".", "--features", "local"], target("quick-local")),
    process.env.CI ? build([]) : build(["--out-dir", "build-closed", "."], target("quick-closed")),
  ]);
}
