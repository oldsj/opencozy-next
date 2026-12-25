// Learning points, for the walk through the contract (test/access.test.mjs) and for `make dev`.
export async function make({ adult, childId }) {
  const rule = await adult.made("/learning/rules", { activityKey: "read_book", points: 5, dailyLimit: 20 });
  const link = await adult.made("/learning/links", { childId, provider: "minecraft", externalId: "Builder_7" });
  return { ruleId: rule.id, linkId: link.id };
}

export const bodies = {
  updateAwardRule: (_, body) => ({ ...body, expectedVersion: 1 }),
  linkLearner: ({ childId }, body) => ({ ...body, childId }),
  awardLearning: (_, body) => ({ ...body, externalId: "Builder_7", activityKey: "read_book" }),
};

/** The walk's keys have the permission, but no parent gave them a rule. test/learning.test.mjs has one that works. */
export const refused = { awardLearning: 403 };

/** What the first child built today. */
export async function dev({ home, adult }) {
  const [childId] = home.children;
  const { id } = await adult.made("/learning/rules", { activityKey: "build_house", points: 5, dailyLimit: 20 });
  await adult.made("/learning/links", { childId, provider: "minecraft", externalId: "Builder_42" });
  const { secret } = await adult.made("/credentials", { kind: "service", name: "Learning app", scopes: ["learning:award"], childIds: [childId], allChildren: false, awardRuleIds: [id] });
  const headers = { Cookie: "", Authorization: `Bearer ${secret}` };
  for (let n = 0; n < 3; n++) await adult.post("/learning/awards", { sourceEventId: crypto.randomUUID(), externalId: "Builder_42", activityKey: "build_house" }, { headers });
}
