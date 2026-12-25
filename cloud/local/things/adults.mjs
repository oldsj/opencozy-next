// The parents: for the walk through the contract (test/access.test.mjs).
import { randomUUID } from "node:crypto";

/** An address belongs to one household, and each family of the walk is another. */
const parent = () => ({ name: "Second", email: `${randomUUID()}@example.test` });

export const make = async ({ adult }) => ({ adultId: (await adult.made("/adults", parent())).id });

export const bodies = { addAdult: parent, updateAdult: parent };
