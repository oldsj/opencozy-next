// What each area has made for the tests and for `make dev`: one file per area in things/.
import { readdirSync } from "node:fs";

const folder = new URL("things/", import.meta.url);
export const areas = await Promise.all(readdirSync(folder).map((file) => import(new URL(file, folder))));
