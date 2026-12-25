// Chores, routines, points and the inbox: for the walk through the contract (test/access.test.mjs), and
// for `make dev`.

/** Puts one of each into this family. What comes back fills the names in the contract's paths. */
export async function make({ adult, display, childId }) {
  const [open, waiting, paid] = await Promise.all([1, 2, 3].map((n) => adult.made("/chores", { childId, title: `Chore ${n}`, points: 3 })));
  const routine = await adult.made("/routines", { childId, title: "Bedtime", points: 2, steps: ["Teeth"] });
  await Promise.all([display.post(`/today/chores/${waiting.id}/complete`), adult.post(`/today/chores/${paid.id}/complete`)]);
  return {
    choreId: open.id,
    routineId: routine.id,
    stepId: routine.steps[0].id,
    itemId: (await adult.get("/inbox")).body.items.find((item) => item.kind === "completion").id,
    entryId: (await adult.get(`/children/${childId}/history`)).body.entries.find((entry) => entry.kind === "earned").id,
  };
}

/** The body of a good request, where the contract's example isn't one for this family. */
export const bodies = {
  createChore: ({ childId }, body) => ({ ...body, childId }),
  createRoutine: ({ childId }, body) => ({ ...body, childId }),
  updateChore: ({ childId }, body) => ({ ...body, childId, expectedVersion: 1 }),
  updateRoutine: ({ childId, stepId }, body) => ({ ...body, childId, expectedVersion: 1, steps: [{ id: stepId, title: "Shoes" }] }),
  completeChore: () => ({}),
  checkRoutineStep: () => ({}),
};

/** Where even a good request is refused, because of what `make` makes. */
export const refused = { answerInboxItem: 422 };

/** What `make dev` shows in each of its families. */
export async function dev({ home, adult, display }) {
  for (const childId of home.children) {
    const paid = await adult.made("/chores", { childId, title: "Feed the cat", points: 5 });
    const waiting = await adult.made("/chores", { childId, title: "Make the bed", points: 2 });
    await adult.made("/chores", { childId, title: "Set the table", points: 3 });
    await adult.made("/chores", { childId, title: "Rake the leaves", points: 8, date: home.today(1) });
    await adult.made("/routines", { childId, title: "Bedtime", points: 2, steps: ["Brush teeth", "Pajamas", "Pick a book"] });
    await adult.post(`/today/chores/${paid.id}/complete`);
    await display.post(`/today/chores/${waiting.id}/complete`);
  }
}
