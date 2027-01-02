// Wall screens, for the walk through the contract (test/access.test.mjs).

/** An address of its own, so that made-up families don't count as one network. */
export const address = () => `10.${[0, 0, 0].map(() => Math.floor(Math.random() * 256)).join(".")}`;

export async function make({ home, display }) {
  const { body } = await display.send("POST", "/display/pairings", undefined, { headers: { "CF-Connecting-IP": address() } });
  return { displayId: (await home.as("display")).id, wallCode: body.code };
}

/** The walk doesn't open a WebSocket. */
export const refused = { openLive: 426, openHouseLine: 426 };

export const bodies = { createDisplay: ({ wallCode }, body) => ({ ...body, code: wallCode }) };
