// Dashboard views, for the walk through the contract (test/access.test.mjs) and for `make dev`.
export const make = async ({ adult }) => ({ viewId: (await adult.made("/views", { name: "Kitchen", cards: [{ kind: "today", size: "full" }] })).id });

export const bodies = {
  updateView: (_, body) => ({ ...body, expectedVersion: 1 }),
  chooseDisplayViews: ({ viewId }) => ({ viewIds: [viewId] }),
};

/** One family has two pages on its wall, the other the standard wall. */
export async function dev({ home, adult, display }) {
  if (home.name !== "Maple House") return;
  const cards = [["today", "full"], ["home", "half"], ["tvs", "half"], ["calendar", "half"], ["meals", "half"]].map(([kind, size]) => ({ kind, size }));
  const kitchen = await adult.made("/views", { name: "Kitchen", cards });
  const child = await adult.made("/views", { name: "Robin", cards: [{ kind: "today", size: "half", childId: home.children[0] }, { kind: "calendar", size: "half" }] });
  await adult.send("PUT", `/displays/${display.id}/views`, { viewIds: [kitchen.id, child.id] });
}
