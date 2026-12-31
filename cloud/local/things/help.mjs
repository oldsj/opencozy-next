// AI help, set up with a made-up key and with everybody's yes: for the walk through the contract
// (test/access.test.mjs), and for `make dev`. Who answers is outside/ai.mjs.

export const setup = { pays: "own", service: "anthropic", model: "claude-opus-5-6", key: "made-up-key-for-this-family", questionsAMonth: 300, expectedVersion: 0 };

export async function setUp(adult, more = {}) {
  const { status, text } = await adult.send("PUT", "/help/setup", { ...setup, ...more });
  if (status !== 200) throw new Error(text);
}

/** Everybody who is a parent now says yes to what the page shows. */
export async function agree(home) {
  for (const id of await home.rows("SELECT json_quote(id) AS json FROM adult WHERE removed IS NULL")) {
    const adult = await home.as("adult", { adult: id });
    const { terms, setup: { service, version } } = (await adult.get("/help")).body;
    const { status, text } = await adult.send("PUT", "/help/answer", { yes: true, terms, service, version });
    if (status !== 200) throw new Error(text);
  }
}

export async function make({ home, adult }) {
  await setUp(adult);
  for (;;) {
    await agree(home);
    const { status, body, text } = await adult.post("/help/questions", { text: "Plan dinners for next week" });
    if (status === 200) return { questionId: body.id, suggestionId: body.suggestions[0].id };
    if (body.error?.code !== "not_on") throw new Error(text); // another parent has just come
  }
}

export const bodies = {
  setUpHelp: (_, body) => ({ ...body, expectedVersion: 1 }),
  answerHelp: (_, body) => body,
  askHelp: (_, body) => body,
};

/** One of the families has it. The other can set it up, with any key that begins with `made-up-`. */
export async function dev({ home, adult }) {
  if (home.name !== "Maple House") return;
  await setUp(adult);
  await agree(home);
}
