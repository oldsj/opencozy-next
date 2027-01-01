// `make dev`: the Worker with two made-up families, and in front of it the web app, which reloads as you
// edit it. Nothing is kept: each start makes the families again.
//
// /signin asks who you want to be, as Cloudflare Access would ask who you are. For a parent the Worker then
// gets a token as from Access. The wall and the children's pages come already paired.
// /mcp is for a parent's own Claude, with that parent's address as its token.
import { spawn } from "node:child_process";
import { createServer, request } from "node:http";
import { connect } from "node:net";
import { Transform } from "node:stream";
import { areas } from "./areas.mjs";
import { APP_NAME } from "./name.mjs";
import { SCOPES } from "./contract.mjs";
import { consent } from "./outside/google.mjs";
import { somebody } from "./things/google.mjs";
import { claudeToken, here, start, token } from "./world.mjs";

const { WEB_PORT, API_PORT } = process.env;
const site = `http://localhost:${WEB_PORT}`;
const vars = { ...here.config.vars, HOST: new URL(site).host };
const world = await start({ ...here, config: { ...here.config, vars }, site });

const families = [
  { name: "Maple House", parents: ["Olive", "Ash"], children: ["Robin", "Wren"] },
  { name: "Harbor House", parents: ["Cora"], children: ["Finch"] },
];
/** Everybody one can be: a parent has an address, the others have a cookie. */
const people = [];
for (const { name, parents, children } of families) {
  const adults = parents.map((parent) => [parent, `${parent.toLowerCase()}@example.test`]);
  const home = await world.family({ name, adults, children });
  const adult = await home.as("adult");
  const display = await home.as("display", { scopes: SCOPES, label: "The wall" });
  for (const area of areas) await area.dev?.({ home, adult, display });
  people.push(...adults.map(([parent, email]) => ({ home: name, title: parent, email })));
  people.push({ home: name, title: "The wall", path: "/display", cookie: display.cookie });
  for (const [n, child] of children.entries()) {
    const { cookie } = await home.as("device-web", { children: [home.children[n]], label: `${child}'s iPad` });
    people.push({ home: name, title: `${child}'s page`, path: "/kid", cookie });
  }
}

const choices = (asked) => {
  const list = ({ name }) => {
    const link = ({ title }, n) => `<li><a href="?${new URLSearchParams({ ...asked, as: n })}">${title}</a>`;
    return `<h2>${name}</h2><ul>${people.map((one, n) => (one.home === name ? link(one, n) : "")).join("")}</ul>`;
  };
  return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Who are you?</title>
<body style="font: 1.25rem/1.8 system-ui; margin: 2rem"><h1>Who are you?</h1>${families.map(list).join("")}
<p>A browser is one of them at a time. For a second one, open a private window.`;
};

/** Hands a request on to the Worker, with these headers and cookies on top, and with the name of the site,
 *  which Vite has replaced. */
function pass(asked, answer, headers = {}, cookies = []) {
  const { hostname, port } = world.url;
  const onward = request({ hostname, port, method: asked.method, path: asked.url, headers: { ...asked.headers, host: vars.HOST, ...headers } }, (got) => {
    answer.writeHead(got.statusCode, { ...got.headers, "set-cookie": [...(got.headers["set-cookie"] ?? []), ...cookies] });
    got.pipe(answer);
  });
  onward.on("error", () => answer.destroy());
  asked.pipe(onward);
}

/** The same for a socket, which the Worker accepts or refuses by itself. */
function passSocket(asked, socket) {
  const onward = connect(world.url.port, world.url.hostname, () => {
    const headers = Object.entries({ ...asked.headers, host: vars.HOST }).map(([name, value]) => `${name}: ${value}\r\n`);
    onward.write(`GET ${asked.url} HTTP/1.1\r\n${headers.join("")}\r\n`);
    socket.pipe(onward).pipe(socket);
  });
  onward.on("error", () => socket.destroy());
  socket.on("error", () => onward.destroy());
}

/** Google's page wouldn't know us, so the browser is sent to the one below. */
function passToGoogle(asked, answer) {
  const ours = (part, _, done) => done(null, String(part).replace("https://accounts.google.com", `http://localhost:${API_PORT}`));
  const { hostname, port } = world.url;
  const wanted = { ...asked.headers, host: vars.HOST, "accept-encoding": "identity" }; // text, so it can be changed
  asked.pipe(request({ hostname, port, method: asked.method, path: asked.url, headers: wanted }, (got) => {
    const { "content-length": _, ...headers } = got.headers; // it changes
    got.pipe(new Transform({ transform: ours })).pipe(answer.writeHead(got.statusCode, headers));
  }));
}

const front = createServer((asked, answer) => {
  const { pathname, searchParams } = new URL(asked.url, site);
  if (pathname === "/api/calendar/google/connect") return passToGoogle(asked, answer);
  if (pathname === "/o/oauth2/v2/auth") {
    const back = consent(`https://accounts.google.com${asked.url}`, somebody);
    return answer.writeHead(303, { Location: `${site}${back.pathname}${back.search}` }).end();
  }
  if (pathname === "/mcp") {
    // Access takes a token that it gave to Claude. Here a parent's address is that token.
    const email = /^Bearer (\S+@\S+)$/.exec(asked.headers.authorization ?? "")?.[1];
    if (!people.some((one) => email && one.email === email)) return answer.writeHead(401, { "WWW-Authenticate": "Bearer" }).end();
    return pass(asked, answer, { "cf-access-jwt-assertion": claudeToken(email) });
  }
  if (pathname !== "/signin") return pass(asked, answer);
  const one = people[searchParams.get("as")];
  if (!one) return answer.writeHead(200, { "Content-Type": "text/html" }).end(choices(Object.fromEntries(searchParams)));
  const others = ["__Host-session", "__Host-display", "__Host-device"].filter((name) => !(one.cookie ?? "__Host-session").startsWith(name));
  const cookies = others.map((name) => `${name}=; Path=/; Max-Age=0; Secure`);
  if (one.email) return pass(asked, answer, { cookie: "", "cf-access-jwt-assertion": token(one.email) }, cookies);
  answer.writeHead(303, { Location: one.path, "Set-Cookie": [...cookies, `${one.cookie}; Path=/; HttpOnly; Secure; SameSite=Lax`] }).end();
});
front.on("upgrade", passSocket);
front.listen(API_PORT, "127.0.0.1");

setInterval(() => {
  for (const line of world.log()) console.log(line);
  world.server.clearLogs();
}, 500);

const web = spawn("node_modules/.bin/vite", ["--port", WEB_PORT, "--clearScreen", "false"], {
  cwd: new URL("../../web/", import.meta.url),
  env: { ...process.env, API_PORT },
  stdio: "inherit",
});
const stop = async () => {
  web.kill();
  await world.close();
  process.exit();
};
web.on("exit", stop);
for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, stop);
console.log(`\n  ${APP_NAME} with two made-up families: ${site}/signin\n`);
