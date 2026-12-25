// iPad time: for the walk through the contract (test/access.test.mjs), and for `make dev`.

export async function make({ adult, childId }) {
  const grant = async (body) => (await adult.post(`/children/${childId}/screen-time/grant`, body)).body.screenTime;
  const { credits } = await grant({ minutes: 30 });
  const { windows } = await grant({ minutes: 30, startNow: true });
  return { creditId: credits.at(-1).id, windowId: windows[0].id };
}

export const bodies = {
  confirmScreenTimeLocked: ({ windowId }) => ({ window: windowId }),
  // These need the time that `make` gives.
  endScreenTime: (_, body) => body,
  spendScreenTime: (_, body) => body,
};

/** What `make dev` shows in each of its families. */
export async function dev({ home, adult }) {
  const [first] = home.children;
  for (const childId of home.children) {
    const allowedHours = { schoolNight: { start: "15:30", end: "19:30" }, weekend: { start: "08:00", end: "20:00" } };
    await adult.send("PUT", `/children/${childId}/allowed-hours`, { allowedHours });
    await adult.post(`/children/${childId}/screen-time/grant`, { minutes: 45 });
  }
  await adult.post(`/children/${first}/screen-time/grant`, { minutes: 60, startNow: true });
  await (await home.as("device", { children: [first], label: "The old iPad" })).post(`/children/${first}/time-requests`);
}
