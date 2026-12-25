// A Google account that a parent connected, for the walk through the contract (test/access.test.mjs).
import { randomUUID } from "node:crypto";
import { accounts, account, consent } from "../outside/google.mjs";

const day = (days, time) => `${new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10)}${time}`;

/** A parent goes to Google's page, says yes, and comes back. */
export async function connect(adult, email, said) {
  const { body, text } = await adult.send("POST", "/calendar/google/connect");
  if (!body.authorizeUrl) throw new Error(text);
  const back = consent(body.authorizeUrl, email, said);
  return adult.get(`${back.pathname.slice("/api".length)}${back.search}`);
}

export async function make({ adult }) {
  const back = await connect(adult, `${randomUUID()}@example.test`);
  return { connectionId: new URL(back.headers.get("location"), "https://opencozy.example.test").searchParams.get("connection") };
}

/** The walk doesn't come back from Google. */
export const refused = { googleCallback: 303 };

/** Who says yes in `make dev`, where Google's page is ours. */
export const somebody = "olive@example.test";
if (!accounts.has(somebody)) {
  account(somebody, [
    { id: "piano", summary: "Piano lesson", start: { dateTime: day(1, "T20:00:00Z") }, end: { dateTime: day(1, "T21:00:00Z") } },
    { id: "doctor", summary: "Not shown", visibility: "private", start: { dateTime: day(2, "T14:00:00Z") }, end: { dateTime: day(2, "T15:00:00Z") } },
  ]);
}
