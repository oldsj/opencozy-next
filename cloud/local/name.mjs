import { readFileSync } from "node:fs";

/** The name people see, as the Worker has it. */
export const [, APP_NAME] = /^APP_NAME = (.+)$/m.exec(readFileSync(new URL("../../name.xcconfig", import.meta.url), "utf8"));
