// Rewards and what was asked for: for the walk through the contract (test/access.test.mjs), and for `make dev`.

export async function make({ adult, childId }) {
  const [{ id: rewardId }] = await Promise.all([
    adult.made("/rewards", { title: "Choose a game", cost: 5, kind: "item" }),
    adult.made(`/children/${childId}/points`, { points: 20, reason: "To spend" }),
  ]);
  return { rewardId, redemptionId: (await adult.made(`/children/${childId}/redemptions`, { rewardId })).id };
}

export const bodies = {
  updateReward: (_, body) => ({ ...body, expectedVersion: 1 }),
  redeemReward: ({ rewardId }) => ({ rewardId }),
  fulfilRedemption: () => ({ expectedVersion: 1 }),
  cancelRedemption: () => ({ expectedVersion: 1 }),
};

/** What `make dev` shows in each of its families. */
export async function dev({ home, adult, display }) {
  const [ipad, dinner] = await Promise.all([
    adult.made("/rewards", { title: "30 minutes of iPad", cost: 5, kind: "screen_time", minutes: 30 }),
    adult.made("/rewards", { title: "Choose dinner", cost: 10, kind: "item" }),
    adult.made("/rewards", { title: "An hour of TV", cost: 10, kind: "screen_time", minutes: 60, target: "tv" }),
    adult.made("/rewards", { title: "A trip to the pool", cost: 60, kind: "item" }),
  ]);
  for (const childId of home.children) {
    await adult.made(`/children/${childId}/points`, { points: 25, reason: "Helped in the garden" });
    await adult.made(`/children/${childId}/redemptions`, { rewardId: ipad.id });
    await display.made(`/children/${childId}/redemptions`, { rewardId: dinner.id });
  }
}
