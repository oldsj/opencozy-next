// Dashboard views, for the walk through the contract (test/access.test.mjs).
export const make = async ({ adult }) => ({ viewId: (await adult.made("/views", { name: "Kitchen", cards: [{ kind: "today", size: "full" }] })).id });

export const bodies = {
  updateView: (_, body) => ({ ...body, expectedVersion: 1 }),
  chooseDisplayView: ({ viewId }) => ({ viewId }),
};
