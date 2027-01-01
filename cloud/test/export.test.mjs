// The export: a parent gets everything, and the file opens no door. When this names a column of yours, put it
// into a list in crates/worker/src/household/export.rs, or in here with the reason why nobody needs it.
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { after, test } from "node:test";
import { start } from "../local/world.mjs";

const world = await start();
after(() => world.close());

/** Tables and columns that aren't in the file. Of rows there is one kind: a view that is another parent's own, which is
 *  private to them (`displays.test.mjs`). Every `id` and `version` is left out: they only hold the rest together. */
const LEFT_OUT = {
  backup: "how the backups are doing",
  "calendar.fails": "when it is tried again",
  "calendar.link": "opens a calendar somewhere else",
  calendar_added: "a limit on new links, an hour long",
  "calendar_choice.calendar": "an ID",
  "calendar_choice.series": "an ID",
  "calendar_choice.seen": "when it can be forgotten",
  claude_proposal: "what a parent's Claude proposed, gone after seven days. What was added from it is a meal or a chore",
  claude_use: "a limit on its messages, and when it came last",
  claude_yes: "whether a parent wants it, which they see and change in the app",
  clock: "only for tests",
  code: "a sign-in that is over in two minutes",
  command: "answers to requests, thrown away after a week",
  "credential.device": "an ID",
  "credential.door": "a hash of what opens the door",
  "credential.public_key": "a device's key",
  "device.silent": "whether parents were told that it is silent",
  device_lock: "what a device said last about its lock",
  door_change: "what the Directory hasn't heard yet",
  brought: "what each child had at the move: their points and time from before are listed",
  ending: "when an app or a phone's sign-in ends, and whether parents were told",
  "entry.number": "the order of the list",
  "entry.source": "an ID",
  "entry.undoes": "an ID",
  "finish.child": "the child it is listed with",
  "google_account.token": "opens an account's calendars",
  "google_account.who": "Google's ID for an account",
  "google_calendar.google_id": "Google's ID for a calendar",
  google_leave: "a permission that Google hears is over, gone within a day",
  google_start: "a parent is on Google's page, for ten minutes",
  help_answer: "whether a parent wants AI help, which they see and change in the app",
  help_day: "a limit on questions, for a day",
  help_month: "a limit on questions, and what they cost",
  help_question: "a parent's own questions, which the other parent never sees, gone after a day",
  help_setup: "who answers, and a key that opens an account there",
  help_version: "how often that was changed",
  house: "when the house last asked, and whether parents were told that it stopped",
  "household.asked": "a hash of what the operator made it from",
  job: "what is to be done next",
  key_rule: "which rules a learning app's key may use, by their IDs",
  "learning_award.event": "the app's ID",
  "learning_award.rule": "an ID",
  "learning_award.rule_version": "which version of the rule it was",
  link: "opens a device's page once, within minutes",
  nonce: "signatures that were used",
  "occurrence.finish": "an ID",
  pairing: "a device that is being paired, over in minutes",
  push_address: "where Apple finds a phone",
  push_held: "what a parent without a phone is still to hear",
  push_proof: "what shows Apple that it is us",
  "redemption.reward": "an ID",
  step: "the versions of the tables",
  "time_request.credit": "an ID",
  told: "until when a device may be open",
  "tv.number": "what the house calls it",
  "tv.open_until": "in the list of who opened it",
  "tv.power": "whether it is on now",
  "tv.power_at": "since when",
  "tv.quiet_from": "when to ask again who is watching",
  "tv.reported": "how new the house's last word on that is",
  "tv.tried": "when it last tried to go online",
  "tv.tries_from": "since when it has tried",
  "tv_opening.session": "an ID",
  tv_question: "who is watching, over in minutes",
  "tv_session.hours_end": "a limit while it was on",
  "tv_session.tv_opens": "a limit while it was on",
  "tv_session.warned": "whether the child was told that five minutes were left",
  "unlock.credit": "an ID",
  "unlock.ending": "how the rest of the time is given back, while a device locks",
  wall_network: "a hash of where a wall was",
};

const source = readFileSync(new URL("../crates/worker/src/household/export.rs", import.meta.url), "utf8");
const folder = new URL("../local/things/", import.meta.url);
const areas = await Promise.all(readdirSync(folder).map((file) => import(new URL(file, folder))));

test("a parent can take everything along, but no key", async () => {
  const home = await world.family({ name: 'Maple "House" 🍁', adults: [["Olive", "olive@example.test"]], children: ["Robin", "Wren"] });
  const [childId] = home.children;
  const [adult, display] = await Promise.all([home.as("adult"), home.as("display", { scopes: ["today", "chores:complete", "points:read"] })]);
  for (const area of areas) await area.make({ home, adult, display, childId });
  await adult.post(`/children/${childId}/points`, { points: 5, reason: "Found\n\"the\" cat" });
  const { id: rewardId } = await adult.made("/rewards", { title: "30 minutes of iPad", cost: 5, kind: "screen_time", minutes: 30 });
  await adult.made(`/children/${childId}/redemptions`, { rewardId });
  await home.rows(`INSERT INTO hours VALUES ('${childId}', '15:00', '19:00', '09:00', '20:00')`);

  const [tv] = await home.rows("SELECT json_quote(id) AS json FROM tv WHERE room = 'Den'");
  const watched = (id, child) => home.rows(`INSERT INTO tv_session (id, tv, child, started, charged, ended, why) VALUES ('${id}', '${tv}', ${child}, 1000, 60, 1060, 'done')`);
  await Promise.all([watched("one", `'${childId}'`), watched("two", "NULL")]);

  const { status, body, text } = await adult.get("/household/export");
  assert.equal(status, 200);
  assert.equal(body.household.name, 'Maple "House" 🍁');
  assert.deepEqual(body.children.map(({ name }) => name), ["Robin", "Wren"]);
  const [robin, wren] = body.children;
  const { body: history } = await adult.get(`/children/${childId}/history`);
  assert.ok(history.balance > 0);
  assert.equal(robin.points, history.balance);
  assert.equal(robin.pointsHistory.reduce((sum, { points }) => sum + points, 0), history.balance);
  assert.deepEqual([wren.points, wren.pointsHistory], [0, []]);
  const { target, seconds, secondsLeft } = robin.bankedTime.find(({ boughtWith }) => boughtWith === "30 minutes of iPad");
  assert.deepEqual([target, seconds, secondsLeft], ["ipad", 1800, 1800]);
  assert.deepEqual([robin.allowedHours, wren.allowedHours], [{ schoolNights: ["15:00", "19:00"], weekends: ["09:00", "20:00"] }, undefined]);
  const times = { startedAt: "1970-01-01T00:16:40Z", endedAt: "1970-01-01T00:17:40Z", endReason: "done" };
  assert.deepEqual([robin.tvTime, wren.tvTime, body.tvWatchedByParents], [[{ tvName: "Den TV", ...times, secondsUsed: 60 }], [], [{ tvName: "Den TV", ...times }]]);
  assert.deepEqual([body.recipes.length, body.meals[0].title, robin.ipadTime.length, wren.ipadTime.length], [1, "Lentil soup", 1, 0]);
  for (const secret of await home.rows("SELECT json_quote(door) AS json FROM credential")) assert.ok(!text.includes(secret));

  const tables = await home.rows("SELECT json_quote(name) AS json FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name <> 'sqlite_sequence'");
  const forgotten = [];
  for (const table of tables.filter((table) => !LEFT_OUT[table])) {
    for (const column of await home.rows(`SELECT json_quote(name) AS json FROM pragma_table_info('${table}')`)) {
      const name = `${table}.${column}`;
      if (!["id", "version", "one"].includes(column) && !LEFT_OUT[name] && !new RegExp(`\\b${name}\\b`).test(source)) forgotten.push(name);
    }
  }
  assert.deepEqual(forgotten, []);
});
