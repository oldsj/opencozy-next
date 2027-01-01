// A parent's own Claude, with everybody's yes and a proposal that waits: for the walk through the contract
// (test/access.test.mjs), and for `make dev`.

/** Everybody who is a parent now says yes to what the page shows. */
export async function agree(home) {
  for (const id of await home.rows("SELECT json_quote(id) AS json FROM adult WHERE removed IS NULL")) {
    const adult = await home.as("adult", { adult: id });
    const { terms } = (await adult.get("/claude")).body;
    const { status, text } = await adult.send("PUT", "/claude/answer", { yes: true, terms });
    if (status !== 200) throw new Error(text);
  }
}

export async function make({ home, adult }) {
  for (;;) {
    await agree(home);
    await home.claude("propose_meals", { meals: [{ date: home.today(20), slot: "breakfast", title: "Pancakes" }] });
    const [proposal] = (await adult.get("/claude/proposals")).body.proposals;
    // A child's points have an `entryId` too, so this one is only for its own operation.
    if (proposal) return { proposalId: proposal.id, addClaudeEntry: { entryId: proposal.entries[0].id } };
    if ((await adult.get("/claude")).body.on) throw new Error("nothing was proposed"); // or another parent has just come
  }
}

/** One of the families has it on, and something waits. In the other, a parent can switch it on. */
export async function dev({ home }) {
  if (home.name !== "Maple House") return;
  await agree(home);
  const [robin, wren] = [{ child: "c1", name: "Robin" }, { child: "c2", name: "Wren" }];
  const meals = [["Pasta with peas", 2], ["Lentil soup", 3], ["Tacos", 4]];
  await home.claude("propose_meals", { meals: meals.map(([title, days]) => ({ date: home.today(days), slot: "dinner", title })) });
  await home.claude("propose_chores", { chores: [{ ...robin, title: "Water the plants", points: 3, weekdays: ["tuesday", "friday"] }, { ...wren, title: "Pack the swimming bag", points: 2, date: home.today(1) }] });
}
