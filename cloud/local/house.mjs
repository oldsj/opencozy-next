// A stand-in for what a real house has: a router that keeps its TVs offline unless the server lets them
// online, and a smart-home system that sees them turned on and off. Each has a key for its own call, and
// both know a TV only as `tv-1`. For the tests and for `make dev`.
import { APP_NAME } from "./name.mjs";

/** So many seconds without a valid answer, and the house tells the parents by itself. */
const SILENT = 300;
/** On the line: how often it renews, how long it waits for the answer, and how often it asks while the line is down. */
const [RENEW, ANSWER, ASK] = [25, 10, 15];

/** `ask` is how its question gets to the server, and `tell` how it reaches the parents without the server. */
export async function house(home, { ask = (router) => router.get("/tv/allowances"), tell = () => {}, clock = () => Date.now() / 1000 } = {}) {
  const [router, hub] = await Promise.all(["tv:gate", "tv:report"].map((scope) => home.as("service", { scopes: [scope] })));
  let answered = clock();
  let lost = false;
  const asks = async () => {
    // A refusal is no answer either: with a wrong key the house would stay out of touch, and nobody would know.
    const { status, body } = await ask(router).catch((error) => ({ status: error.code ?? error.name }));
    if (status !== 200) {
      if (!lost && clock() - answered >= SILENT) {
        lost = true;
        tell(`${APP_NAME} doesn't answer your home`);
      }
      throw new Error(`no answer: ${status}`);
    }
    answered = clock();
    if (lost) {
      lost = false;
      tell(`${APP_NAME} answers your home again`);
    }
    return body;
  };
  /** Stays on the line as the contract says for `openHouseLine`, and asks only while it is down. Whenever other TVs may be online, `hears` gets them. */
  const stay = (hears) => {
    let [line, last, before] = [undefined, { at: 0, tvs: [] }, ""];
    let [pause, opens, renews, asked, waits] = [5, 0, 0, 0, undefined];
    const take = ({ serverTime, tvs }) => {
      const at = Date.parse(serverTime) / 1000;
      if (at >= last.at) last = { at, tvs };
      [answered, waits] = [clock(), undefined];
    };
    const goOn = async () => {
      line?.said.splice(0).forEach(take);
      const late = waits !== undefined && clock() - waits >= ANSWER;
      if (late) line.close();
      if (late || line?.closed !== undefined) [line, waits, opens, pause] = [undefined, undefined, clock() + pause, Math.min(pause * 2, 30)];
      if (!line && clock() >= opens) {
        line = await router.listen("/house/line").catch(() => undefined);
        line?.first.forEach(take);
        [opens, pause, renews] = line ? [opens, 5, 0] : [clock() + pause, Math.min(pause * 2, 30), 0];
      }
      if (line && clock() >= renews) {
        line.send("renew");
        [renews, waits] = [clock() + RENEW, clock()];
      }
      if (!line && clock() - asked >= ASK) {
        asked = clock();
        await asks().then(({ serverTime, allowances }) => take({ serverTime, tvs: allowances }), () => {});
      }
      const gone = clock() - last.at;
      const online = last.tvs.filter(({ secondsRemaining }) => secondsRemaining > gone).map(({ key }) => key);
      if (online.join() !== before) hears(online);
      before = online.join();
      setTimeout(goOn, 500);
    };
    return goOn();
  };
  return {
    stay,
    /** Asks, as the router does every few seconds. What comes back is online for so many seconds, and nothing else is. */
    online: async () => Object.fromEntries((await asks()).allowances.map(({ key, secondsRemaining }) => [key, secondsRemaining])),
    /** A TV that is kept offline tries to go online. */
    tries: async (key) => {
      const { body } = await router.post("/tv/attempts", { attempts: [{ key, lastSeenAt: (await asks()).serverTime }] });
      return body.results[0].state;
    },
    /** A TV is turned on (`playing`) or `off`, or does something else that a media player does. `ago`: since how many seconds. */
    power: async (key, state, ago) => {
      const lastChanged = ago === undefined ? undefined : new Date(Date.parse((await asks()).serverTime) - ago * 1000).toISOString();
      return (await hub.post("/tv/power", { key, state, lastChanged })).body;
    },
  };
}
