// The backup from before: what is in it arrives, and what can't come along is said before anything is written.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { randomUUID as id } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import { fileURLToPath } from "node:url";
import { start } from "../local/world.mjs";
import { LEFT, move, TABLES, VERSION } from "../operator/old.mjs";

const world = await start();
after(() => world.close());

const columns = (table) => TABLES[table].replaceAll("|", "").split(/ +/);
const field = (value) => (value === null ? "\\N" : String(value).replace(/[\\\t\n]/g, (sign) => ({ "\\": "\\\\", "\t": "\\t", "\n": "\\n" })[sign]));
const copy = (table, names, rows) => [`COPY opencozy.${table} (${names.join(", ")}) FROM stdin;`, ...rows.map((row) => row.map(field).join("\t")), "\\.", ""];

/** These rows as `pg_dump` writes them, with every table that the old app has. */
const dump = (rows, { version = VERSION, end = "-- PostgreSQL database dump complete" } = {}) => [
  ...copy("schema_migrations", ["version", "sha256"], [["0000_check_functions", "0"], [version, "0"]]),
  ...Object.keys(LEFT).flatMap((table) => copy(table, ["id"], [])),
  ...Object.keys(TABLES).flatMap((table) => copy(table, columns(table), (rows[table] ?? []).map((row) => columns(table).map((name) => row[name] ?? null)))),
  "--", end, "--", "",
].join("\n");

const TAKEN = Date.parse("2026-03-12T20:00:00-04:00");
const NOW = { taken: TAKEN, now: TAKEN };

let families = 0;
/** A made-up family in the old app's tables: Robin has 12 points and time for both screens, Wren is archived and has TV time. */
function family() {
  const [house, robin, wren, cat, plants, books, morning, brush, dress] = Array.from({ length: 9 }, id);
  const [monday, tuesday, untouched, routine, fed, again, took, oldest, ready, late] = Array.from({ length: 10 }, id);
  const [ice, movie, eaten, watched, gift, rule, event, award, learned, soup, den] = Array.from({ length: 11 }, id);
  const [made, email] = ["2026-01-05 08:00:00-05", `olive${++families}@example.test`];
  const title = "Feed the \\ \"cat\"\tand\nthe fish"; // everything that pg_dump writes in another way
  const at = (day, time) => `2026-03-${day} ${time}-04`;
  const mine = (rows) => rows.map((row) => ({ household_id: house, created_at: made, version: 1, ...row }));
  const chore = (row) => ({ assigned_child_id: robin, title, points: 5, schedule_kind: "daily", ...row });
  const day = (row) => ({ assigned_child_id: robin, title_snapshot: title, points_snapshot: 5, ...row });
  const entry = (row) => ({ child_id: robin, description_snapshot: title, ...row });
  const answer = (row) => ({ title_snapshot: title, points_snapshot: 5, decided_by: "u1", ...row });
  const rows = {
    household: [{ id: house, name: "Maple House", time_zone: "America/New_York", lock_message: "Come and find us", game_portal_domains: "{portal.example.test}", game_domains: "{}" }],
    household_owner: mine([{ user_id: "u1" }]),
    auth_user: [{ id: "u1", name: "Olive", email }, { id: "u2", name: "Gone", email: "gone@example.test" }],
    child: mine([
      { id: wren, name: "Wren", color: "lilac", created_at: "2026-01-06 08:00:00-05", archived_at: at("01", "08:00:00").replace("-04", "-05") },
      { id: robin, name: "Robin", color: "teal", school_night_start: 900, school_night_end: 1140, weekend_start: 545, weekend_end: 1200 },
    ]),
    reward: mine([{ id: ice, name: "Ice cream", cost: 4 }, { id: movie, name: "Movie", cost: 3, screen_time_minutes: 30, screen_time_target: "tv" }]),
    reward_redemption: mine([
      { id: eaten, reward_id: ice, child_id: robin, name_snapshot: "Ice cream", cost_snapshot: 4, state: "canceled", created_at: at("10", "10:00:00"), settled_at: at("10", "11:00:00") },
      { id: watched, reward_id: movie, child_id: robin, name_snapshot: "Movie", cost_snapshot: 3, state: "fulfilled", created_at: at("10", "12:00:00"), settled_at: at("10", "12:00:00"), fulfilled_at: at("10", "12:00:00"), screen_time_minutes_snapshot: 30, screen_time_target_snapshot: "tv" },
      { id: gift, child_id: robin, name_snapshot: "Extra time", cost_snapshot: 0, state: "fulfilled", created_at: at("10", "13:00:00"), settled_at: at("10", "13:00:00"), fulfilled_at: at("10", "13:00:00"), screen_time_minutes_snapshot: 20, screen_time_target_snapshot: "personal" },
    ]),
    chore_definition: mine([
      chore({ id: cat }),
      chore({ id: plants, title: "Water the plants", points: 2, schedule_kind: "weekdays", weekdays: "{1,3,7}" }),
      chore({ id: books, title: "Return the books", points: 2, schedule_kind: "once", scheduled_day: "2026-03-20" }),
    ]),
    routine_definition: mine([{ id: morning, assigned_child_id: robin, title: "Morning", points: 3, steps: JSON.stringify([{ id: brush, title: "Brush teeth" }, { id: dress, title: "Get dressed" }]) }]),
    chore_occurrence: mine([
      day({ id: monday, chore_id: cat, local_day: "2026-03-09" }),
      day({ id: tuesday, chore_id: cat, local_day: "2026-03-10" }),
      day({ id: untouched, chore_id: cat, local_day: "2026-03-11" }),
    ]),
    routine_occurrence: mine([day({ id: routine, routine_id: morning, local_day: "2026-03-10", title_snapshot: "Morning", points_snapshot: 3, checked_step_ids: `{${brush}}` })]),
    completion_approval: mine([
      answer({ id: id(), chore_occurrence_id: monday, state: "approved", requested_at: at("09", "17:00:00"), decided_at: at("09", "18:00:00"), ledger_id: fed }),
      answer({ id: id(), chore_occurrence_id: monday, state: "withdrawn", requested_at: at("09", "16:00:00"), decided_at: at("09", "16:01:00"), decided_by: null }),
      answer({ id: id(), chore_occurrence_id: tuesday, state: "approved", requested_at: at("10", "07:00:00"), decided_at: at("10", "07:10:00.5"), ledger_id: again, decided_by: "u2" }),
      answer({ id: late, routine_occurrence_id: routine, title_snapshot: "Morning", points_snapshot: 3, state: "rejected", requested_at: at("10", "08:00:00"), decided_at: at("10", "08:05:00"), reason: "Socks!" }),
    ]),
    point_ledger: mine([
      entry({ id: again, occurrence_id: tuesday, delta: 5, created_at: at("10", "07:10:00.5") }), // not in order, as a table is
      entry({ id: took, occurrence_id: tuesday, delta: -5, created_at: at("10", "07:10:00.25") }),
      entry({ id: oldest, occurrence_id: tuesday, delta: 5, created_at: at("10", "07:10:00.125") }), // without a parent's yes
      entry({ id: fed, occurrence_id: monday, delta: 5, created_at: at("09", "18:00:00") }),
      entry({ id: id(), redemption_id: eaten, reward_entry_type: "spend", delta: -4, created_at: at("10", "10:00:00") }),
      entry({ id: id(), redemption_id: eaten, reward_entry_type: "refund", delta: 4, created_at: at("10", "11:00:00") }),
      entry({ id: id(), redemption_id: watched, reward_entry_type: "spend", delta: -3, created_at: at("10", "12:00:00") }),
      entry({ id: learned, external_award_id: award, external_entry_type: "award", delta: 5, created_at: at("11", "23:30:00"), description_snapshot: "build_house" }),
    ]),
    chore_award_reversal: mine([{ award_id: oldest, reversal_id: took }]),
    chore_active_award: mine([{ ledger_id: fed, occurrence_id: monday }, { ledger_id: again, occurrence_id: tuesday }]),
    award_rule: mine([{ id: rule, activity_key: "build_house", points: 7, daily_limit: 70, version: 2 }]),
    external_identity_link: mine([
      { child_id: robin, provider: "minecraft", external_id: "Builder_1", linked_at: made, unlinked_at: at("12", "08:00:00") },
      { child_id: robin, provider: "minecraft", external_id: "Builder_2", linked_at: at("12", "08:00:00") },
    ]),
    external_award: mine([{ id: award, source_event_id: event, child_id: robin, rule_id: rule, rule_snapshot: JSON.stringify({ activityKey: "build_house", points: 5, version: 1 }), ledger_id: learned }]),
    personal_credit: mine([{ child_id: robin, seconds: 1200, used_seconds: 300 }, { child_id: robin, seconds: 86_400, used_seconds: 0 }]),
    tv_credit: mine([{ child_id: robin, seconds: 1800, used_seconds: 0 }, { child_id: wren, seconds: 61, used_seconds: 0 }]),
    screen_time_grant: mine([{ id: ready, ends_at: at("12", "19:59:59") }, { id: gift, ends_at: at("12", "20:30:00") }]),
    screen_time_grant_cut: mine([{ grant_id: gift }]),
    gated_tv: mine([
      { id: den, name: "Den TV", room: "Den", open_start: 1260, open_end: 420, open_days: 62, ha_entity_id: "media_player.den" },
      { id: id(), name: "Old TV", created_at: "2026-01-02 08:00:00-05", archived_at: made },
    ]),
    recipe: mine([{ id: soup, title: "Soup", servings: 4, ingredients: '{Leeks,"Salt, \\"fine\\"",""}', instructions: '{"Cut.\nCook."}' }]),
    meal_plan_entry: mine([{ id: id(), local_day: "2026-03-13", meal_type: "dinner", recipe_id: soup }, { id: id(), local_day: "2026-01-13", meal_type: "lunch", recipe_id: soup }]),
    dashboard_view: mine([
      { id: id(), name: "K".repeat(90), widgets: JSON.stringify([
        { type: "meals", x: 3, y: 1, w: 3, config: { title: "Yum" } }, { type: "calendar", x: 0, y: 1, w: 4 }, { type: "responsibilities", x: 0, y: 0, w: 3 },
        { type: "weather", x: 0, y: 2, w: 6 }, { type: "calendar", x: 0, y: 3, w: 6 }, null, "?",
      ]) },
      { id: id(), name: "Weather only", widgets: '[{"type": "weather"}]' },
      { id: id(), name: "Broken", widgets: "{}" },
      { id: id(), name: "Before", widgets: "[]", archived_at: made },
    ]),
  };
  return { rows, robin, wren, cat, plants, books, morning, monday, routine, oldest, again, took, event, soup, den, late, eaten, entry, mine, title };
}

/** Makes the family on the server and brings everything along. */
async function arrives({ make, lines }) {
  const object = id();
  const ask = async (call, file) => {
    const { status, json } = await world.object("HOUSEHOLD", object, { Operator: call }, file);
    return { status, body: JSON.parse(json) };
  };
  assert.equal((await ask({ Make: make })).status, 200);
  const { status, body } = await ask({ Import: { keep: true } }, lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  assert.deepEqual([status, body.match, body.kept], [200, true, true], JSON.stringify(body));
  return body;
}

test("everything that is in the backup arrives", async () => {
  const old = family();
  const { robin, wren } = old;
  const moved = move(dump(old.rows), NOW);
  assert.deepEqual(moved.waits, []);
  const all = Object.groupBy(moved.lines.map((line) => Object.entries(line)[0]), ([kind]) => kind);
  const of = (kind) => all[kind].map(([, line]) => line);

  assert.deepEqual(moved.make, {
    name: "Maple House", zone: "America/New_York", parents: [{ name: "Olive", email: old.rows.auth_user[0].email }],
    children: [{ id: robin, name: "Robin", color: "teal" }, { id: wren, name: "Wren", color: "lilac" }],
  });
  assert.deepEqual(of("totals"), [[{ child: robin, points: 12, ipad: 87_300, tv: 1800 }, { child: wren, points: 0, ipad: 0, tv: 61 }]]);
  assert.deepEqual(of("hours").map(({ schoolNights, weekends }) => [schoolNights, weekends]), [[["15:00", "19:00"], ["09:05", "20:00"]]]);
  assert.deepEqual(of("task").map(({ title, days, date }) => [title, days, date]), [[old.title, 127, null], ["Water the plants", 1 + 2 + 8, null], ["Return the books", 0, "2026-03-20"], ["Morning", 127, null]]);
  assert.deepEqual(of("entry").map(({ points }) => points), [5, 5, -5, 5, -4, 4, -3, 5]);
  const days = of("day").map(({ task, day, ticked, reason, finishes }) => [task, day, ticked.length, reason, finishes.map(({ id, approved, by }) => [id, approved, by])]);
  assert.deepEqual(days, [
    [old.cat, "2026-03-09", 0, null, [[of("entry")[0].id, true, "u1"]]],
    [old.cat, "2026-03-10", 0, null, [[old.again, true, "u2"], [old.oldest, true, null]]],
    [old.morning, "2026-03-10", 1, "Socks!", [[old.late, false, "u1"]]],
  ]);
  assert.deepEqual(of("learningAward").map(({ event, day, account, ruleVersion }) => [event, day, account, ruleVersion]), [[old.event, "2026-03-11", "Builder_1", 1]], "the family's day, and the account it had then");
  assert.deepEqual(of("learningLink").map(({ account }) => account), ["Builder_2"]);
  assert.deepEqual(of("recipe").map(({ ingredients, steps }) => [ingredients, steps]), [[["Leeks", 'Salt, "fine"', ""], ["Cut.\nCook."]]]);
  assert.equal(of("meal").length, 1);
  assert.deepEqual(of("tv").map(({ id, number, hours }) => [id, number, hours]), [[old.den, 1, { start: "21:00", end: "07:00", days: ["mon", "tue", "wed", "thu", "fri"] }]]);
  assert.ok(!JSON.stringify(moved).includes("media_player"), "what the house calls it stays there");
  assert.deepEqual(of("view").map(({ name, cards }) => [name.length, cards]), [[80, [{ kind: "today", size: "full" }, { kind: "calendar", size: "full" }, { kind: "meals", size: "half" }]]]);
  assert.ok(moved.secret.includes(`tv-1 is the old app's TV ${old.den}`));

  const { lines, byNobodyHere } = await arrives(moved);
  assert.deepEqual([lines.entry, lines.day, lines.time, byNobodyHere], [8, 3, 3, 2]);
});

test("what waits or runs is said first, and goes on only when it is told to", async () => {
  const more = {
    "wait for a parent: 1. They can't": (old) => old.rows.completion_approval.push({ ...old.rows.completion_approval[0], id: id(), chore_occurrence_id: old.rows.chore_occurrence[2].id, state: "pending", decided_at: null, decided_by: null, ledger_id: null }),
    "wait for a parent: 1. Their 4 points": (old) => {
      const asked = id();
      old.rows.reward_redemption.push({ ...old.rows.reward_redemption[0], id: asked, state: "pending", settled_at: null });
      old.rows.point_ledger.push(...old.mine([old.entry({ id: id(), redemption_id: asked, reward_entry_type: "spend", delta: -4, created_at: "2026-03-12 08:00:00-04" })]));
    },
    "asked for more time: 1": (old) => { old.rows.time_request = old.mine([{ state: "pending" }, { state: "approved" }]); },
    "ask who is watching: 1": (old) => { old.rows.tv_prompt = old.mine([{ state: "pending" }, { state: "answered" }]); },
    "iPad time that runs: 1. Up to 90 seconds": (old) => old.rows.screen_time_grant.push(...old.mine([{ id: id(), ends_at: "2026-03-12 20:01:30-04" }])),
    "TV time that runs: 1": (old) => { old.rows.tv_session = old.mine([{ ended_at: null }, { ended_at: "2026-03-12 08:00:00-04" }]); },
    // One for that day, and not one that is paid: with another date it would be paid twice.
    "aren't paid: 1": (old) => {
      const [car, washed, points] = [id(), id(), id()];
      const once = (row) => ({ assigned_child_id: old.robin, points: 2, schedule_kind: "once", ...row });
      old.rows.chore_definition.push(...old.mine([once({ id: id(), title: "Clean the shed", scheduled_day: "2026-03-12" }), once({ id: car, title: "Wash the car", scheduled_day: "2026-03-10" })]));
      old.rows.chore_occurrence.push(...old.mine([{ id: washed, chore_id: car, assigned_child_id: old.robin, local_day: "2026-03-10", title_snapshot: "Wash the car", points_snapshot: 2 }]));
      old.rows.point_ledger.push(...old.mine([old.entry({ id: points, occurrence_id: washed, delta: 2, created_at: "2026-03-10 09:00:00-04" })]));
      old.rows.chore_active_award.push(...old.mine([{ ledger_id: points, occurrence_id: washed }]));
    },
  };
  const everything = family();
  for (const [words, add] of Object.entries(more)) {
    const old = family();
    for (const one of [old, everything]) add(one);
    const { waits, lines, lastWindow } = move(dump(old.rows), NOW);
    assert.equal(lines, undefined, words);
    assert.ok(waits.length === 1 && waits[0].includes(words), waits.join());
    assert.equal(lastWindow, words.startsWith("iPad") ? "2026-03-13T00:01:30.000000Z" : "2026-03-12T23:59:59.000000Z");
  }
  const moved = move(dump(everything.rows), { ...NOW, leave: true });
  assert.equal(moved.waits.length, 7);
  assert.equal(moved.lines.at(-1).totals[0].points, 14, "the points of the reward went back");
  assert.deepEqual(moved.secret.filter((line) => line.includes("another date")).map((line) => /here: (.+) \(/.exec(line)[1]), ["Clean the shed"]);
  await arrives(moved);
});

test("a backup that it doesn't know all of is refused", () => {
  const { rows } = family();
  const whole = dump(rows);
  const wrong = {
    "a whole backup": dump(rows, { end: "" }),
    "another step": dump(rows, { version: "0046_more" }),
    "pets has rows": whole + copy("pets", ["id"], [["1"]]).join("\n"),
    "doesn't know: nickname": whole.replace("COPY opencozy.child (household_id, id, name,", "COPY opencozy.child (household_id, id, nickname,"),
    "point_ledger is missing": whole.replace("COPY opencozy.point_ledger", "COPY other.point_ledger").replace(/COPY other[^]*?\\\.\n/, ""),
    "has a word": whole.replaceAll("\tdaily\t", "\tmonthly\t"),
    "newer than the time": dump({ ...rows, point_ledger: rows.point_ledger.with(0, { ...rows.point_ledger[0], created_at: "2026-03-12 20:00:01-04" }) }),
    "paid chores doesn't fit": dump({ ...rows, chore_active_award: rows.chore_active_award.slice(1) }),
    "Households in it: 2": dump({ ...rows, household: [rows.household[0], { ...rows.household[0], id: id() }] }),
  };
  for (const [words, text] of Object.entries(wrong)) {
    assert.throws(() => move(text, { ...NOW, leave: true }), (error) => error.message.includes(words) && !/Robin|cat|example/.test(error.message), words);
  }
  assert.throws(() => move(whole, { ...NOW, now: TAKEN - 1 }), /later than now/, "what still ran would look as if it was over");
  assert.ok(move(whole + copy("pets", ["id"], []).join("\n"), NOW).lines, "an empty table loses nothing");
});

test("its files are for one person only, and the screen has no names", async () => {
  const folder = mkdtempSync(join(tmpdir(), "opencozy-old-"));
  const { rows, mine } = family();
  writeFileSync(join(folder, "backup.sql"), dump({ ...rows, tv_prompt: mine([{ state: "pending" }]) }));
  const run = (...args) => new Promise((resolve) => {
    execFile(process.execPath, [fileURLToPath(new URL("../operator/old.mjs", import.meta.url)), join(folder, "backup.sql"), "2026-03-12T20:00:00-04:00", ...args], (error, stdout, stderr) => resolve({ code: error?.code ?? 0, said: stdout + stderr }));
  });
  const out = join(folder, "out");
  const refused = await run(out);
  assert.deepEqual([refused.code, existsSync(out)], [1, false], refused.said);
  assert.match(refused.said, /ask who is watching: 1[^]*Nothing was written/);
  assert.match((await run(fileURLToPath(new URL("out", import.meta.url)), "--leave-waiting")).said, /in a Git repository/);

  const { code, said } = await run(out, "--leave-waiting");
  assert.equal(code, 0, said);
  const files = ["family.json", "move.jsonl", "report.txt"].map((name) => join(out, name));
  assert.deepEqual([out, ...files].map((path) => statSync(path).mode & 0o777), [0o700, 0o600, 0o600, 0o600]);
  assert.match(readFileSync(files[2], "utf8"), /^Robin: 12 points, 87300 seconds/);
  assert.doesNotMatch(said + refused.said, /Robin|Wren|Olive|cat|books|example\.test|Den TV/);
  assert.equal((await run(out, "--leave-waiting")).code, 1, "it writes over nothing");
});
