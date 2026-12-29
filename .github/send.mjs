// Sends what this job built to the release Worker. That makes a version of it which isn't live. Then it waits for the
// owner's yes, or goes live by itself, as the owner has set for this app.
//
//   node send.mjs https://releaser.example.workers.dev blog public          the folder with the pages
//   node send.mjs https://releaser.example.workers.dev app dist build       and the one with the code: index.js and what
//                                                                           it imports, all .js and .wasm beside it
//   node send.mjs https://releaser.example.workers.dev app - build          only code
//
// It comes from oldsj/releaser, send/send.mjs. The job needs `permissions: id-token: write`, and no key of any kind:
// GitHub signs for which repository, branch and workflow this is.
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative, sep } from "node:path";

const [releaser = "", app = "", folder = "", code = ""] = process.argv.slice(2);
const { ACTIONS_ID_TOKEN_REQUEST_URL: ask, ACTIONS_ID_TOKEN_REQUEST_TOKEN: may } = process.env;
if (!releaser || !app || !folder) throw new Error("send.mjs RELEASER APP PAGES [CODE]");
if (!ask || !may)
  throw new Error("This job may not ask GitHub for a token: it needs id-token: write");

/** What a browser is told that a file is. @type {Record<string, string>} */
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".json": "application/json",
  ".map": "application/json",
  ".webmanifest": "application/manifest+json",
  ".xml": "application/xml",
  ".yml": "text/yaml; charset=utf-8",
  ".pdf": "application/pdf",
  ".wasm": "application/wasm",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".glb": "model/gltf-binary",
  ".mp3": "audio/mpeg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};
/** These two set headers and redirects. Cloudflare reads them, and nobody can open them. */
const RULES = ["_headers", "_redirects"];

/** What the code may be made of. @type {Record<string, string>} */
const CODE = { ".js": "application/javascript+module", ".wasm": "application/wasm" };

/** GitHub's word for which job this is, for this Worker only. It is short-lived, so each request gets a new one. */
async function token() {
  const url = `${ask}&audience=${encodeURIComponent(new URL(releaser).origin)}`;
  const answer = await fetch(url, { headers: { authorization: `Bearer ${may}` } });
  if (!answer.ok) throw new Error(`GitHub gave no token: ${answer.status}`);
  return (await answer.json()).value;
}

/** Another release is on its way, or somebody didn't answer. Both pass. */
class Later extends Error {}

/** @param {string} path @param {string | FormData} body */
async function post(path, body) {
  // Its size has to be known before, so the form is put together here.
  const whole = new Response(body);
  const headers = {
    authorization: `Bearer ${await token()}`,
    "content-type": whole.headers.get("content-type") ?? "application/json",
  };
  const bytes = await whole.arrayBuffer();
  const answer = await fetch(`${releaser}/${app}/${path}`, {
    method: "POST",
    headers,
    body: bytes,
  });
  const said = await answer.text();
  if (answer.ok) return said ? JSON.parse(said) : undefined;
  // not_there: Cloudflare didn't find a version that it had just made.
  const passes = /"(busy|no_answer|not_there|github_unavailable|something_else_is_live)"/.test(
    said,
  );
  throw new (passes ? Later : Error)(
    `The release Worker said ${answer.status} to ${path}: ${said}`,
  );
}

/** @type {Map<string, { file: string, type: string }>} By hash: two files that are the same are sent once. */
const contents = new Map();
/** @type {Record<string, { hash: string, size: number }>} */
const files = {};
const pages = folder === "-" ? [] : readdirSync(folder, { recursive: true, withFileTypes: true });
for (const entry of pages) {
  const file = join(entry.parentPath, entry.name);
  const path = relative(folder, file).split(sep).join("/");
  if (!entry.isFile() || RULES.includes(path)) continue;
  const ending = extname(entry.name).toLowerCase();
  const type = TYPES[ending] ?? "application/null"; // that is how Cloudflare calls no type at all
  if (!TYPES[ending]) console.log(`${path}: a browser won't be told what kind of file it is`);
  // The type is part of it, or two files that are the same but for their names would get one type.
  const hash = createHash("sha256").update(`${type}\n`).update(readFileSync(file));
  const short = hash.digest("hex").slice(0, 16);
  files[`/${path}`] = { hash: short, size: statSync(file).size };
  contents.set(short, { file, type });
}

/** @param {string} name @param {string} content_type @param {Buffer} content */
const module = (name, content_type, content) => ({
  name,
  content_type,
  content_base64: content.toString("base64"),
});

async function send() {
  const { build, buckets, settings } = await post("builds", JSON.stringify({ files }));
  console.log(`Build ${build}: ${Object.keys(files).length} files, in ${buckets.length} parts`);
  for (const bucket of buckets) {
    const form = new FormData();
    for (const hash of bucket) {
      const content = contents.get(hash);
      if (!content) throw new Error("The release Worker asks for a file that isn't here");
      const text = readFileSync(content.file).toString("base64");
      form.append(hash, new File([text], hash, { type: content.type }));
    }
    await post(`builds/${build}/pages`, form);
  }
  const modules = [];
  for (const name of folder === "-" ? [] : RULES) {
    if (!existsSync(join(folder, name))) continue;
    let text = readFileSync(join(folder, name), "utf8");
    // A few live settings belong in there, such as another address of the app. They aren't secrets, but this log is for
    // more people than they are, so only their names are said.
    for (const [setting, value] of Object.entries(settings).filter(() => name === "_headers")) {
      if (!text.includes(setting)) throw new Error(`_headers doesn't have the word ${setting}`);
      text = text.replaceAll(setting, () => String(value));
      console.log(`${setting} is filled in`);
    }
    modules.push(module(name, "text/plain", Buffer.from(text)));
  }
  for (const name of code ? readdirSync(code) : []) {
    const type = CODE[extname(name)];
    if (type) modules.push(module(name, type, readFileSync(join(code, name))));
  }
  const main_module = code ? "index.js" : undefined;
  return await post(`builds/${build}`, JSON.stringify({ main_module, modules }));
}

for (let tries = 1; ; tries++) {
  try {
    const { release, tap, line } = await send();
    console.log(`Release ${release} ${tap ? "waits for the owner's yes to" : "goes live now"}:`);
    console.log(line);
    break;
  } catch (error) {
    if (!(error instanceof Later) || tries === 10) throw error;
    console.log(`${error.message}. Again in 20 seconds, from the start.`);
    await new Promise((done) => setTimeout(done, 20_000));
  }
}
