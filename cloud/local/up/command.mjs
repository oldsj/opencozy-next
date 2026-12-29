// Stands in for wrangler, cloudflared, npm, pbcopy and open in the test of first/up.mjs. The test answers.
import { readFileSync, writeFileSync } from "node:fs";

const [name, ...args] = process.argv.slice(2);
const config = args[args.findIndex((arg) => ["-c", "--config"].includes(arg)) + 1];
const answer = await fetch(process.env.STAND_IN, {
  method: "POST",
  headers: { "X-Command": name },
  body: JSON.stringify({
    args,
    env: process.env,
    cwd: process.cwd(),
    input: ["pbcopy", "wrangler"].includes(name) ? readFileSync(0, "utf8") : "",
    config: name === "wrangler" && args[0] === "deploy" ? readFileSync(config, "utf8") : undefined,
  }),
});
const { out = "", error = "", status = 0, report } = await answer.json();
if (report && process.env.WRANGLER_OUTPUT_FILE_PATH) writeFileSync(process.env.WRANGLER_OUTPUT_FILE_PATH, report);
process.stdout.write(out);
process.stderr.write(error);
process.exitCode = status;
