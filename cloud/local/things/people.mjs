// The household, its children and its phones, for the walk through the contract (test/access.test.mjs).
export const make = async ({ home }) => ({ phoneSessionId: (await home.as("phone")).id });

export const bodies = {
  updateChild: (_, body) => ({ ...body, expectedVersion: 1 }),
  setPushMute: () => ({ until: new Date(Date.now() + 86_400_000).toISOString() }),
  updateHousehold: (_, body) => ({ ...body, expectedVersion: 1 }),
};
