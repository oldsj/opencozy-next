// Children's devices, for the walk through the contract (test/access.test.mjs).
export const make = async ({ home, childId }) => ({ deviceId: (await home.as("device", { children: [childId] })).id });

export const bodies = { createDevicePairing: ({ childId }) => ({ childId }) };
