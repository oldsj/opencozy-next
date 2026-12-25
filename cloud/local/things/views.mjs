// Dashboard views, for the walk through the contract (test/access.test.mjs) and for `make dev`.
export const make = async ({ adult }) => ({ viewId: (await adult.made("/views", { name: "Kitchen", cards: [{ kind: "today", size: "full" }] })).id });

export const bodies = {
  updateView: (_, body) => ({ ...body, expectedVersion: 1 }),
  chooseDisplayView: ({ viewId }) => ({ viewId }),
};

/** One family has a view on its wall, the other the standard wall. */
export async function dev({ home, adult, display }) {
  if (home.name !== "Maple House") return;
  const cards = [["today", "full"], ["home", "half"], ["tvs", "half"], ["calendar", "half"], ["meals", "half"]].map(([kind, size]) => ({ kind, size }));
  const { id: viewId } = await adult.made("/views", { name: "Kitchen", cards });
  await adult.send("PUT", `/displays/${display.id}/view`, { viewId });
}
