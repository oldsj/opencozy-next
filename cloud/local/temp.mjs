import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

/** A new folder that is gone when this process ends. */
export function temporary(name) {
  const folder = realpathSync(mkdtempSync(join(tmpdir(), `opencozy-${name}-`)));
  process.on("exit", () => rmSync(folder, { recursive: true, force: true }));
  return folder;
}
