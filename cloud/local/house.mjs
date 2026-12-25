// A stand-in for what a real house has: a router that keeps its TVs offline unless the server lets them
// online, and a smart-home system that sees them turned on and off. Each has a key for its own call, and
// both know a TV only as `tv-1`. For the tests and for `make dev`.
export async function house(home) {
  const [router, hub] = await Promise.all(["tv:gate", "tv:report"].map((scope) => home.as("service", { scopes: [scope] })));
  const asks = async () => (await router.get("/tv/allowances")).body;
  return {
    /** Asks, as the router does every few seconds. What comes back is online for so many seconds, and nothing else is. */
    online: async () => Object.fromEntries((await asks()).allowances.map(({ key, secondsRemaining }) => [key, secondsRemaining])),
    /** A TV that is kept offline tries to go online. */
    tries: async (key) => {
      const { body } = await router.post("/tv/attempts", { attempts: [{ key, lastSeenAt: (await asks()).serverTime }] });
      return body.results[0].state;
    },
    /** A TV is turned on (`playing`) or `off`, or does something else that a media player does. */
    power: async (key, state) => (await hub.post("/tv/power", { key, state })).body,
  };
}
