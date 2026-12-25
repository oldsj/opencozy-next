// Home tiles, for the walk through the contract (test/access.test.mjs) and for `make dev`.
export const make = async ({ adult }) => ({ tileId: (await adult.made("/home/tiles", { key: "back-door", label: "Back door", kind: "door" })).id });

export const bodies = { updateHomeTile: (_, body) => ({ ...body, expectedVersion: 1 }) };

export async function dev({ home, adult }) {
  const tiles = [["kitchen", "Kitchen", "fahrenheit", "70.5"], ["back-door", "Back door", "door", "closed"], ["washer", "Washer", "appliance", "on"]];
  for (const [key, label, kind] of tiles) await adult.made("/home/tiles", { key, label, kind });
  const house = await home.as("service", { scopes: ["home:report"], label: "The house" });
  await house.post("/house/tiles", { values: tiles.map(([key, , , value]) => ({ key, value })) });
}
