// Reads a backup of the app that a family had before, and writes what the import takes:
//   node operator/old.mjs <backup.sql> "<when it was made>" <a new folder>
// README.md, "The backup from before". It asks nobody and changes nothing. The screen shows counts; names are
// only in the files that it writes.
import { mkdir, writeFile } from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { outside, privately } from "./ask.mjs";

/** The last step of the old app's tables that this was written for. */
export const VERSION = "0045_parent_push_mute";

/** What is read, and behind the bar what stays there. A column that isn't here stops it, so nothing gets lost unseen. */
export const TABLES = {
  household: "id name time_zone lock_message game_portal_domains game_domains | created_at archived_at",
  household_owner: "household_id user_id created_at | push_muted_until",
  auth_user: "id name email | email_verified image created_at updated_at",
  child: "household_id id name color created_at archived_at school_night_start school_night_end weekend_start weekend_end",
  reward: "household_id id name cost version created_at archived_at screen_time_minutes screen_time_target",
  reward_redemption: "household_id id reward_id child_id name_snapshot cost_snapshot version state created_at settled_at fulfilled_at screen_time_minutes_snapshot screen_time_target_snapshot | reward_version refunded_points device_id",
  chore_definition: "household_id id assigned_child_id title points schedule_kind scheduled_day weekdays version created_at archived_at",
  routine_definition: "household_id id assigned_child_id title points steps version created_at archived_at",
  chore_occurrence: "household_id id chore_id assigned_child_id local_day title_snapshot points_snapshot | time_zone_snapshot schedule_kind_snapshot scheduled_day_snapshot weekdays_snapshot definition_version version created_at archived_at",
  routine_occurrence: "household_id id routine_id assigned_child_id local_day title_snapshot points_snapshot checked_step_ids | time_zone_snapshot steps_snapshot definition_version version created_at",
  completion_approval: "household_id id chore_occurrence_id routine_occurrence_id title_snapshot points_snapshot state requested_at decided_at decided_by reason ledger_id | child_id local_day version request_command_id device_id",
  point_ledger: "household_id id child_id occurrence_id routine_occurrence_id redemption_id external_award_id routine_entry_type reward_entry_type external_entry_type delta description_snapshot created_at | occurrence_version command_id",
  chore_award_reversal: "household_id award_id | reversal_id",
  chore_active_award: "household_id ledger_id | occurrence_id",
  award_rule: "household_id id activity_key points daily_limit version archived_at",
  external_identity_link: "household_id child_id provider external_id linked_at unlinked_at",
  external_award: "household_id id source_event_id child_id rule_id rule_snapshot ledger_id",
  personal_credit: "household_id child_id seconds used_seconds | redemption_id target minutes created_at",
  tv_credit: "household_id child_id seconds used_seconds | redemption_id target minutes created_at",
  screen_time_grant: "household_id id ends_at | redemption_id child_id target minutes starts_at",
  screen_time_grant_cut: "household_id grant_id | child_id cut_at refunded_seconds cut_by created_at",
  time_request: "household_id state | id child_id device_id version created_at decided_at decided_by choice redemption_id granted_until",
  tv_prompt: "household_id state | id tv_id source version created_at decided_at decided_by session_id",
  tv_session: "household_id ended_at | id tv_id watcher child_id charged_seconds started_at end_reason started_by ended_by ends_by warned_at",
  gated_tv: "household_id id name room created_at archived_at open_start open_end open_days open_until | ha_entity_id power power_changed_at attempts_since last_attempt_at",
  recipe: "household_id id title servings ingredients instructions version archived_at | created_at",
  meal_plan_entry: "household_id id local_day meal_type recipe_id version | created_at",
  dashboard_view: "household_id id name widgets version created_at archived_at",
};

const STAYS = {
  "parents sign in again": "auth_account auth_session auth_verification owner_bootstrap parent_passkey parent_session webauthn_challenge",
  "devices are paired again": "device device_nonce device_pairing device_web_session",
  "walls are paired again": "display_pairing display_session",
  "keys are made again": "assistant_credential service_credential service_credential_award_rule service_credential_child",
  "calendars are connected again": "calendar_assignment calendar_assignment_person calendar_google_connection calendar_occurrence calendar_series calendar_source icloud_calendar icloud_connection icloud_occurrence icloud_resource icloud_series",
  "the house is connected again": "home_assistant_connection home_assistant_entity",
  "the house knows the TVs' addresses": "gated_tv_mac",
  "only a log": "command screen_time_event tv_open_event",
};
/** The tables that stay there, each with the reason. */
export const LEFT = Object.fromEntries(Object.entries(STAYS).flatMap(([why, tables]) => tables.split(" ").map((table) => [table, why])));

/** Something is wrong with the backup, or with how it was asked for. Its words never quote the backup. */
export class Stop extends Error {}
const stop = (words) => { throw new Stop(words); };

const list = (names) => names.trim().split(/ +/);
const sum = (rows, value) => rows.reduce((all, row) => all + value(row), 0);
const compare = (a, b) => (a < b ? -1 : Number(a > b));

/** The rows of a plain `pg_dump`: `COPY opencozy.child (id, …) FROM stdin;`, a line for each row, and `\.`. */
function read(dump) {
  if (!dump.includes("\n-- PostgreSQL database dump complete")) stop("This isn't a whole backup in pg_dump's plain format.");
  const [tables, left] = [{}, {}];
  let version;
  const lines = dump.split("\n");
  for (let n = 0; n < lines.length; n++) {
    const [, table, names] = /^COPY (?:opencozy\.)?(\S+) \((.+)\) FROM stdin;$/.exec(lines[n]) ?? [];
    if (!table) continue;
    const from = n + 1;
    while (n < lines.length && lines[n] !== "\\.") n++;
    const rows = lines.slice(from, n).map((line) => line.split("\t").map(plain));
    if (table === "schema_migrations") version = rows.map(([name]) => name).sort().at(-1);
    else if (Object.hasOwn(LEFT, table)) left[table] = rows.length;
    else if (Object.hasOwn(TABLES, table)) tables[table] = known(table, names.replaceAll('"', "").split(", "), rows);
    else if (rows.length > 0) stop(`The table ${table} has rows, and this doesn't know it.`);
  }
  for (const table of Object.keys(TABLES)) if (!tables[table]) stop(`The table ${table} is missing. The backup has to have all of them, with their rows.`);
  if (version !== VERSION) stop(`The old app's tables are at another step than ${VERSION}. See what changed there first.`);
  return { tables, left };
}

function known(table, names, rows) {
  const [wanted, stays = ""] = TABLES[table].split("|");
  const strange = names.find((name) => !list(`${wanted} ${stays}`).includes(name));
  if (strange) stop(`The table ${table} has a column that this doesn't know: ${strange}.`);
  const missing = list(wanted).find((name) => !names.includes(name));
  if (missing) stop(`The table ${table} has no column ${missing}.`);
  const at = list(wanted).map((name) => [name, names.indexOf(name)]);
  return rows.map((row) => Object.fromEntries(at.map(([name, place]) => [name, row[place]])));
}

const ESCAPES = { b: "\b", f: "\f", n: "\n", r: "\r", t: "\t", v: "\v" };
const plain = (field) => (field === "\\N" ? null : field.replace(/\\(.)/g, (_, sign) => ESCAPES[sign] ?? sign));

/** `{1,"two, three"}` */
const array = (text) => [...text.slice(1, -1).matchAll(/"((?:[^"\\]|\\.)*)"|([^,]+)/gs)].map(([, quoted, bare]) => bare ?? quoted.replace(/\\(.)/gs, "$1"));

/** `2026-03-09 08:00:00.123456-04` in UTC, to the microsecond, and always as long. So they sort as text. */
function utc(text) {
  if (text === null) return null;
  const [, day, time, part = "", hours, minutes = "00"] = /^(\d{4}-\d\d-\d\d) (\d\d:\d\d:\d\d)(?:\.(\d+))?([+-]\d\d)(?::(\d\d))?$/.exec(text) ?? [];
  const at = Date.parse(`${day}T${time}${hours}:${minutes}`);
  if (Number.isNaN(at)) stop("There is a time in it that can't be read.");
  return `${new Date(at).toISOString().slice(0, 19)}.${part.padEnd(6, "0")}Z`;
}

const number = (text) => (text === null ? null : Number(text));
const clock = (minutes) => [Math.floor(minutes / 60), minutes % 60].map((part) => String(part).padStart(2, "0")).join(":");
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const EVERY_DAY = 127;

/** One of the names it knows, by its new name. */
const one = (table, names, value) => (Object.hasOwn(names, value) ? names[value] : stop(`The table ${table} has a word that this doesn't know.`));
const screen = (table, target) => (target === null ? null : one(table, { personal: "ipad", tv: "tv" }, target));

/** Everything that the import takes, from a backup that was made at `taken`. What waits for somebody or runs doesn't
 *  come along, so it goes on only with `leave`. The day of `now` is the day of the move. */
export function move(dump, { taken, household, leave = false, now = Date.now() }) {
  if (taken > now) stop("The time you gave is later than now. When was it made?");
  const { tables, left } = read(dump);
  const family = household ? tables.household.find(({ id }) => id === household) : tables.household[0];
  if (!family || (!household && tables.household.length > 1)) stop(`Households in it: ${tables.household.length}. Say which one with --household and its ID.`);
  const of = (table) => tables[table].filter((row) => row.household_id === family.id);
  const dated = new Intl.DateTimeFormat("en-CA", { timeZone: family.time_zone, dateStyle: "short" });
  const [lines, notes, secret] = [[], [], []];
  const add = (kind, rows) => lines.push(...rows.map((row) => ({ [kind]: row })));
  const note = (what, count, why) => { if (count > 0) notes.push(`${what}: ${count}${why ? `. ${why}` : ""}`); };

  const ledger = of("point_ledger").map((row) => ({
    ...row,
    points: Number(row.delta),
    kind: row.reward_entry_type ?? row.routine_entry_type ?? row.external_entry_type ?? (Number(row.delta) > 0 ? "award" : "reversal"),
    on: row.occurrence_id ?? row.routine_occurrence_id,
    at: utc(row.created_at),
  }));
  const asked = of("completion_approval").map((row) => ({
    ...row,
    state: one("completion_approval", { pending: "pending", approved: "approved", rejected: "rejected", withdrawn: "withdrawn" }, row.state),
    on: row.chore_occurrence_id ?? row.routine_occurrence_id,
    at: utc(row.requested_at),
    decided: utc(row.decided_at),
  }));
  const redeemed = of("reward_redemption").map((row) => ({
    ...row,
    state: one("reward_redemption", { pending: "pending", fulfilled: "fulfilled", canceled: "cancelled" }, row.state),
    at: utc(row.created_at),
  }));
  const times = [...ledger, ...asked, ...redeemed].flatMap(({ at, decided }) => [at, decided ?? at]);
  const newest = times.sort().at(-1);
  if (newest && Date.parse(newest) > taken) stop("It has something newer than the time you gave. When was it made?");

  const days = [
    ...of("chore_occurrence").map((row) => ({ ...row, task: row.chore_id, ticked: [] })),
    ...of("routine_occurrence").map((row) => ({ ...row, task: row.routine_id, ticked: array(row.checked_step_ids) })),
  ];

  const pending = (rows) => rows.filter(({ state }) => state === "pending");
  const waiting = pending(redeemed);
  const cut = new Set(of("screen_time_grant_cut").map((row) => row.grant_id));
  const windows = of("screen_time_grant").filter((row) => !cut.has(row.id)).map((row) => utc(row.ends_at)).sort();
  const running = windows.map((ends) => Math.ceil((Date.parse(ends) - taken) / 1000)).filter((left) => left > 0);
  const shown = { newest, lastWindow: windows.at(-1) };

  // The old app has a list of its own of what is paid and wasn't taken back.
  const back = new Set(of("chore_award_reversal").map((row) => row.award_id));
  const paid = ledger.filter((row) => row.occurrence_id !== null && row.kind === "award" && !back.has(row.id));
  if (new Set(paid.map(({ id }) => id)).symmetricDifference(new Set(of("chore_active_award").map((row) => row.ledger_id))).size > 0) stop("The old app's list of paid chores doesn't fit its points.");
  const dayOf = new Map(days.map((row) => [row.id, { task: row.task, day: row.local_day }]));
  // They stay on the wall until somebody does them. Here nothing dated before the first day can be done, and that is tomorrow.
  const once = new Set(paid.map(({ on }) => `${dayOf.get(on).task} ${dayOf.get(on).day}`));
  const living = new Map(of("child").filter((row) => row.archived_at === null).map((row) => [row.id, row.name]));
  const undone = of("chore_definition").filter((row) => row.schedule_kind === "once" && row.archived_at === null && living.has(row.assigned_child_id)
    && row.scheduled_day <= dated.format(now) && !once.has(`${row.id} ${row.scheduled_day}`));
  const waits = [
    ["Chores and routines that wait for a parent", pending(asked).length, `They can't be ticked again here, so their ${sum(pending(asked), (row) => Number(row.points_snapshot))} points would be lost.`],
    ["Rewards that wait for a parent", waiting.length, `Their ${sum(waiting, (row) => Number(row.cost_snapshot))} points would go back to the children, who can ask again.`],
    ["Children who asked for more time", pending(of("time_request")).length, "They would have to ask again."],
    ["TVs that ask who is watching", pending(of("tv_prompt")).length, "They would ask again."],
    ["iPad time that runs", running.length, `Up to ${sum(running, (left) => left)} seconds of it would be lost.`],
    ["TV time that runs", of("tv_session").filter((row) => row.ended_at === null).length, "It would end there. What is left stays banked."],
    ["One-time chores for today or earlier that aren't paid", undone.length, "Nobody can do them here before a parent gives them another date. With --leave-waiting, report.txt names them."],
  ].filter(([, count]) => count > 0).map(([what, count, then]) => `${what}: ${count}. ${then}`);
  if (waits.length > 0 && !leave) return { waits, ...shown };

  const users = new Map(tables.auth_user.map((user) => [user.id, user]));
  const oldestFirst = (rows) => rows.sort((a, b) => compare(utc(a.created_at), utc(b.created_at)) || compare(a.id, b.id));
  const owners = oldestFirst(of("household_owner")).map((row) => users.get(row.user_id));
  const children = oldestFirst(of("child"));
  const make = {
    name: family.name,
    zone: family.time_zone,
    parents: owners.map(({ name, email }) => ({ name, email })),
    children: children.map(({ id, name, color }) => ({ id, name, color })),
  };

  lines.push({ move: { format: 1 } });
  const who = (id) => (users.has(id) ? id : null);
  const named = new Set([...owners.map(({ id }) => id), ...asked.map((row) => who(row.decided_by))]);
  add("parent", [...named].filter(Boolean).map((id) => ({ id, email: users.get(id).email })));
  if (family.lock_message !== null) lines.push({ lockMessage: family.lock_message });
  const [gamePortals, games] = [array(family.game_portal_domains), array(family.game_domains)];
  if (gamePortals.length + games.length > 0) lines.push({ blockedSites: { gamePortals, games } });

  add("child", children.map((row) => ({ id: row.id, created: utc(row.created_at), archived: utc(row.archived_at) })));
  const hours = children.map((row) => ({ child: row.id, all: [row.school_night_start, row.school_night_end, row.weekend_start, row.weekend_end].map(number) }));
  const whole = hours.filter(({ all }) => !all.includes(null));
  add("hours", whole.map(({ child, all }) => ({ child, schoolNights: all.slice(0, 2).map(clock), weekends: all.slice(2).map(clock) })));
  note("Children with only some of their allowed hours", hours.filter(({ all }) => all.some((time) => time !== null)).length - whole.length, "The old app took that as none, and so does this");

  add("reward", of("reward").map((row) => ({
    id: row.id, title: row.name, cost: Number(row.cost), target: screen("reward", row.screen_time_target), minutes: number(row.screen_time_minutes),
    created: utc(row.created_at), archived: utc(row.archived_at), version: Number(row.version),
  })));
  add("redemption", redeemed.filter((row) => row.reward_id !== null && row.state !== "pending").map((row) => ({
    id: row.id, reward: row.reward_id, child: row.child_id, title: row.name_snapshot, cost: Number(row.cost_snapshot),
    target: screen("reward_redemption", row.screen_time_target_snapshot), minutes: number(row.screen_time_minutes_snapshot), at: row.at,
    fulfilled: utc(row.fulfilled_at), cancelled: row.state === "cancelled" ? utc(row.settled_at) : null, version: Number(row.version),
  })));
  note("Gifts of time, and yeses to more time", redeemed.filter((row) => row.reward_id === null).length, "They aren't rewards here. What is left of their time is banked");

  const task = (kind, row, more) => ({
    id: row.id, kind, child: row.assigned_child_id, title: row.title, points: Number(row.points), ...more,
    created: utc(row.created_at), archived: utc(row.archived_at), version: Number(row.version),
  });
  add("task", of("chore_definition").map((row) => task("chore", row, { days: weekdays(row), date: row.scheduled_day, steps: [] })));
  add("task", of("routine_definition").map((row) => task("routine", row, { days: EVERY_DAY, date: null, steps: JSON.parse(row.steps) })));

  const answers = Map.groupBy(asked.filter(({ state }) => ["approved", "rejected"].includes(state)), ({ on }) => on);
  const yes = new Map(asked.filter(({ state }) => state === "approved").map((row) => [row.ledger_id, row]));
  const unasked = Map.groupBy(ledger.filter((row) => row.on !== null && row.kind === "award" && !yes.has(row.id)), ({ on }) => on);
  const touched = days.map((row) => {
    const said = (answers.get(row.id) ?? []).sort((a, b) => compare(a.at, b.at) || compare(a.id, b.id));
    const last = said.at(-1);
    const finishes = [
      // One that was approved has the ID of its points.
      ...said.map((answer) => ({
        id: answer.state === "approved" ? answer.ledger_id : answer.id, title: answer.title_snapshot, points: Number(answer.points_snapshot),
        at: answer.at, approved: answer.state === "approved", decided: answer.decided, by: who(answer.decided_by),
      })),
      // Points that nobody was asked about, from before the old app had an inbox.
      ...(unasked.get(row.id) ?? []).map(({ id, points, at }) => ({ id, title: row.title_snapshot, points, at, approved: true, decided: at, by: null })),
    ];
    return {
      task: row.task, day: row.local_day, child: row.assigned_child_id, points: Number(row.points_snapshot), ticked: row.ticked,
      reason: last?.state === "rejected" ? last.reason : null, finishes: finishes.sort((a, b) => compare(a.at, b.at)),
    };
  }).filter(({ ticked, finishes }) => ticked.length + finishes.length > 0);
  add("day", touched.sort((a, b) => compare(a.day, b.day)));
  note("Days of a chore or routine without a tick or an answer", days.length - touched.length, "There is nothing to take");
  note("Times that a child took back what they had finished", asked.filter(({ state }) => state === "withdrawn").length);

  add("awardRule", of("award_rule").map((row) => ({
    id: row.id, activity: row.activity_key, points: Number(row.points), dailyLimit: Number(row.daily_limit), archived: row.archived_at !== null, version: Number(row.version),
  })));
  const links = of("external_identity_link").map((row) => ({ ...row, from: utc(row.linked_at), to: utc(row.unlinked_at) })).sort((a, b) => compare(b.from, a.from));
  add("learningLink", links.filter(({ to }) => to === null).map((row) => ({ child: row.child_id, provider: row.provider, account: row.external_id, at: row.from })));
  note("Learning accounts that were unlinked", links.filter(({ to }) => to !== null).length);
  const paidWith = new Map(ledger.map((row) => [row.id, row]));
  let nameless = 0;
  add("learningAward", of("external_award").map((row) => {
    const [paid, rule] = [paidWith.get(row.ledger_id), JSON.parse(row.rule_snapshot)];
    // The old app didn't keep the account. It is the one that the child had then, or else the latest.
    const theirs = links.filter((link) => link.child_id === row.child_id);
    const link = theirs.find(({ from, to }) => from <= paid.at && (to === null || to > paid.at)) ?? theirs[0];
    nameless += link ? 0 : 1;
    return {
      id: row.id, event: row.source_event_id, child: row.child_id, rule: row.rule_id, ruleVersion: rule.version, points: paid.points,
      day: dated.format(new Date(paid.at)), provider: link?.provider ?? "minecraft", account: link?.external_id ?? "", activity: rule.activityKey,
    };
  }));
  note("Accounts of learning awards, where the child never had one", nameless, "The awards come along");

  const notTaken = new Set(waiting.map(({ id }) => id));
  // Oldest first. Within one moment, what is undone comes before what undoes it.
  const order = ({ kind }) => ["award", "spend", "refund", "reversal"].indexOf(kind);
  const moved = ledger.filter((row) => !notTaken.has(row.redemption_id)).sort((a, b) => compare(a.at, b.at) || order(a) - order(b) || compare(a.id, b.id));
  add("entry", moved.map((row) => ({
    id: row.id, child: row.child_id, kind: row.kind, points: row.points,
    for: row.on !== null ? { day: dayOf.get(row.on) } : row.redemption_id !== null ? { redemption: row.redemption_id } : { learningAward: row.external_award_id },
    title: row.description_snapshot, by: who(yes.get(row.id)?.decided_by), at: row.at,
  })));

  // Straight from the old tables. The import compares them with what it made of the lines above.
  const banked = (table, child) => sum(of(table).filter((row) => row.child_id === child), (row) => Number(row.seconds) - Number(row.used_seconds));
  const totals = children.map(({ id }) => ({
    child: id,
    points: sum(of("point_ledger").filter((row) => row.child_id === id && !notTaken.has(row.redemption_id)), (row) => Number(row.delta)),
    ipad: banked("personal_credit", id),
    tv: banked("tv_credit", id),
  }));
  add("time", totals.flatMap(({ child, ipad, tv }) => [{ child, screen: "ipad", seconds: ipad }, { child, screen: "tv", seconds: tv }]).filter(({ seconds }) => seconds > 0));
  secret.push(...totals.map(({ points, ipad, tv }, n) => `${children[n].name}: ${points} points, ${ipad} seconds of iPad time, ${tv} seconds of TV time`));
  secret.push(...undone.map((row) => `This one-time chore for ${row.scheduled_day} isn't paid, and needs another date here: ${row.title} (${living.get(row.assigned_child_id)}, ${row.points} points)`));

  add("recipe", of("recipe").map((row) => ({
    id: row.id, title: row.title, servings: Number(row.servings), ingredients: array(row.ingredients), steps: array(row.instructions),
    archived: row.archived_at !== null, version: Number(row.version),
  })));
  const oldest = dated.format(taken - 30 * 86_400_000);
  const meals = Object.groupBy(of("meal_plan_entry"), (row) => (row.local_day < oldest ? "old" : "planned"));
  add("meal", (meals.planned ?? []).map((row) => ({ id: row.id, date: row.local_day, slot: row.meal_type, recipe: row.recipe_id, version: Number(row.version) })));
  note("Meals from more than 30 days before", meals.old?.length ?? 0);

  const tvs = oldestFirst(of("gated_tv").filter((row) => row.archived_at === null));
  add("tv", tvs.map((row, n) => ({ id: row.id, number: n + 1, name: row.name, room: row.room, hours: openHours(row), created: utc(row.created_at) })));
  note("TVs that were removed", of("gated_tv").length - tvs.length);
  note("TVs that a parent had opened until later", tvs.filter((row) => row.open_until !== null && Date.parse(utc(row.open_until)) > taken).length, "They aren't open here");
  const over = (table) => of(table).filter((row) => (table === "tv_session" ? row.ended_at !== null : row.state !== "pending")).length;
  note("Times that somebody watched a TV", over("tv_session"));
  note("Answers to who is watching a TV", over("tv_prompt"));
  note("Answers to children who asked for more time", over("time_request"));
  note("iPad time that is over", of("screen_time_grant").length - running.length);
  secret.push(...tvs.map(({ id }, n) => `tv-${n + 1} is the old app's TV ${id}`));
  add("view", views(oldestFirst(of("dashboard_view")), { note, secret }));

  lines.push({ totals });
  for (const [table, count] of Object.entries(left)) note(table, count, `Not taken: ${LEFT[table]}`);
  return { waits, make, lines, notes, secret, ...shown };
}

/** The new bits are Sunday 1 to Saturday 64. The old days are Monday 1 to Sunday 7. */
function weekdays(chore) {
  const days = { once: () => 0, daily: () => EVERY_DAY, weekdays: () => array(chore.weekdays).reduce((all, day) => all | (1 << (Number(day) % 7)), 0) };
  return one("chore_definition", days, chore.schedule_kind)();
}

function openHours(tv) {
  if (tv.open_start === null) return null;
  const days = tv.open_days === null ? {} : { days: DAYS.filter((_, n) => Number(tv.open_days) & (1 << n)) };
  return { start: clock(Number(tv.open_start)), end: clock(Number(tv.open_end)), ...days };
}

const CARDS = { responsibilities: "today", calendar: "calendar", meals: "meals", "home-assistant": "home" };
const MOST_VIEWS = 20;

/** The walls' layouts. What has no place here is left out and said, and never stops the rest. */
function views(old, { note, secret }) {
  const live = old.filter((row) => row.archived_at === null);
  let [dropped, titles, renamed] = [0, 0, 0];
  const made = live.map((row) => {
    const widgets = [JSON.parse(row.widgets)].flat().map((widget) => widget ?? {});
    const place = (value) => (Number.isFinite(value) ? value : Infinity);
    const cards = [];
    for (const { type, w, config } of widgets.sort((a, b) => compare(place(a.y), place(b.y)) || compare(place(a.x), place(b.x)))) {
      const kind = Object.hasOwn(CARDS, type) ? CARDS[type] : undefined;
      if (!kind || cards.some((card) => card.kind === kind)) {
        dropped++;
        continue;
      }
      cards.push({ kind, size: kind === "today" || w >= 4 ? "full" : "half" });
      titles += config?.title ? 1 : 0;
    }
    const name = [...row.name.trim()].slice(0, 80).join("");
    if (name !== row.name.trim()) {
      renamed++;
      secret.push(`This view's name was too long and is cut: ${row.name}`);
    }
    return { id: row.id, name, cards, version: Number(row.version) };
  });
  const full = made.filter(({ cards }) => cards.length > 0);
  secret.push(...made.filter(({ cards }) => cards.length === 0).map(({ name }) => `This view isn't taken, because it has no card that there is here: ${name}`));
  secret.push(...full.slice(MOST_VIEWS).map(({ name }) => `This view isn't taken, because there can be only ${MOST_VIEWS}: ${name}`));
  note("Views that were archived", old.length - live.length);
  note("Views without a card that there is here", made.length - full.length);
  note(`Views beyond the ${MOST_VIEWS} that there can be`, full.length - MOST_VIEWS);
  note("Views whose name was cut to 80 letters", renamed);
  note("Cards of views that there aren't here, or that a view had twice", dropped);
  note("Cards that lost a title of their own", titles);
  return full.slice(0, MOST_VIEWS);
}

/** An error of ours could quote the backup. */
function carefully(work) {
  try {
    return work();
  } catch (error) {
    if (error instanceof Stop) throw error;
    throw new Error(`This script has a mistake or the backup is damaged: ${/old\.mjs:\d+/.exec(error.stack)?.[0]}. Nothing was written.`);
  }
}

async function main() {
  const options = { household: { type: "string" }, "leave-waiting": { type: "boolean" } };
  const { positionals: [file, when, folder], values } = parseArgs({ allowPositionals: true, options });
  if (!folder) stop('Write: node operator/old.mjs <backup.sql> "2026-03-09 20:15" <a new folder>');
  const taken = Date.parse(when);
  if (Number.isNaN(taken)) stop('Write when the backup was made like "2026-03-09 20:15".');
  const to = join(await outside(dirname(resolve(folder))), basename(resolve(folder)));
  const dump = await privately(file);
  const { waits, make, lines, notes, secret, newest, lastWindow } = carefully(() => move(dump, { taken, household: values.household, leave: values["leave-waiting"] }));

  const said = (time) => new Date(time).toLocaleString("en-US", { dateStyle: "full", timeStyle: "long" });
  console.log([
    `The backup was made on ${said(taken)}. Is that right? By that it knows what still ran.`,
    ...(newest ? [`The newest thing in it is from ${said(newest)}.`] : []),
    ...(lastWindow ? [`The last iPad time in it ends on ${said(lastWindow)}.`] : []), "",
  ].join("\n"));
  if (waits.length > 0) console.log(["SOMETHING STILL WAITS OR RUNS THERE, AND DOESN'T COME ALONG:", ...waits, ""].join("\n"));
  if (!lines) stop("Nothing was written. Settle that in the old app and make a new backup. Or add --leave-waiting to go on without it.");
  await mkdir(to, { mode: 0o700 });
  const write = (name, text) => writeFile(join(to, name), text, { mode: 0o600, flag: "wx" });
  await write("family.json", JSON.stringify({ Make: make }, null, 2));
  await write("move.jsonl", lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
  await write("report.txt", secret.map((line) => `${line}\n`).join(""));

  const kinds = Object.entries(Object.groupBy(lines.slice(1, -1), (line) => Object.keys(line)[0]));
  console.log([
    "Lines for the import:", ...kinds.map(([kind, all]) => `  ${kind}: ${all.length}`), "",
    "What doesn't come along:", ...notes.map((line) => `  ${line}`), "",
    "Written: family.json (for Make), move.jsonl (for the import) and report.txt (every child's totals, the chores that need another date, the TVs' numbers). They have names in them.",
  ].join("\n"));
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
