// The import: a family arrives with every point and every second, or nothing of it does.
import assert from "node:assert/strict";
import { randomUUID as id } from "node:crypto";
import { after, test } from "node:test";
import { caller, start } from "../local/world.mjs";

const world = await start();
after(() => world.close());

/** Tables that the import leaves as they are. A new one goes in here with the reason, or gets a kind of line. */
const NOT_MOVED = {
  adult: "made with the household",
  backup: "how the backups are doing",
  calendar: "everybody connects theirs again",
  calendar_added: "a limit on new links, an hour long",
  calendar_choice: "goes with the calendar's events",
  calendar_event: "comes anew with its calendar",
  claude_proposal: "nobody's Claude came in before",
  claude_use: "nobody's Claude came in before",
  claude_yes: "nobody's Claude came in before",
  clock: "only for tests",
  code: "a sign-in that is over in two minutes",
  command: "answers to requests, thrown away after a week",
  credential: "everybody signs in and pairs again",
  device: "paired again",
  device_lock: "a device says it again",
  door_change: "what the Directory hasn't heard yet",
  ending: "an app says it again when it registers",
  google_account: "a parent connects it again",
  google_calendar: "comes with its account",
  google_leave: "a permission that Google hears is over",
  google_start: "a parent is on Google's page",
  help_answer: "nobody had AI help before",
  help_day: "nobody had AI help before",
  help_month: "nobody had AI help before",
  help_question: "nobody had AI help before",
  help_setup: "nobody had AI help before",
  help_version: "nobody had AI help before",
  house: "when the house last asked",
  household: "made before",
  job: "what is to be done next",
  key_rule: "a learning app gets a new key",
  link: "opens a device's page once, within minutes",
  lock_event: "what happened on a locked device",
  nonce: "signatures that were used",
  pairing: "a device that is being paired",
  push_address: "a phone registers again",
  push_held: "what a parent without a phone is still to hear",
  push_mute: "a parent mutes it again",
  push_proof: "what shows Apple that it is us",
  screen_day: "how much time it was on each day there. The balance has moved",
  step: "the versions of the tables",
  tile: "new here",
  time_request: "nothing waits, and a yes is in the balance",
  told: "what a device paired here was told",
  tv_opening: "who opened a TV there",
  tv_question: "nothing waits",
  tv_session: "who watched there. Its seconds are off the balance",
  unlock: "nothing runs, and its seconds are off the balance",
  wall_network: "where a wall was",
  wall_page: "a wall is paired again",
};

const at = (day, time = "12:00") => `${day}T${time}:00Z`;

/** A made-up family as the file has it: Robin has 16 points and some time, Wren is archived and has time too. */
function family(home) {
  const [robin, wren] = home.children;
  const [day, before] = [home.today(-3), home.today(-4)];
  const [cat, morning, books, ice, ipad] = [id(), id(), id(), id(), id()];
  const [brush, dress] = [id(), id()];
  const [paid, undone, back, again, routine] = [id(), id(), id(), id(), id()];
  const [eaten, canceled, bought] = [id(), id(), id()];
  const [house, book, built, read, event, soup] = [id(), id(), id(), id(), id(), id()];
  const by = "old-user-1";
  const made = at(home.today(-20));
  const yes = (id, title, points, day, time) => ({ id, title, points, at: at(day, time), approved: true, decided: at(day, time), by });
  const lines = [
    { move: { format: 1 } },
    { parent: { id: by, email: "Olive@Example.test" } },
    { parent: { id: "old-user-2", email: "gone@example.test" } },
    { child: { id: robin, created: at("2024-01-02"), archived: null } },
    { child: { id: wren, created: at("2024-01-01"), archived: made } },
    { lockMessage: "Come and find us" },
    { blockedSites: { gamePortals: ["Portal.example.test"], games: ["game.example.test", "other.example.test"] } },
    { hours: { child: robin, schoolNights: ["15:00", "19:00"], weekends: ["09:00", "20:00"] } },
    { reward: { id: ice, title: "Ice cream", cost: 4, target: null, minutes: null, created: made, archived: null, version: 2 } },
    { reward: { id: ipad, title: "30 minutes of iPad", cost: 3, target: "ipad", minutes: 30, created: made, archived: null, version: 1 } },
    { redemption: { id: eaten, reward: ice, child: robin, title: "Ice cream", cost: 4, target: null, minutes: null, at: at(day, "10:00"), fulfilled: at(day, "10:05"), cancelled: null, version: 2 } },
    { redemption: { id: canceled, reward: ice, child: robin, title: "Ice cream", cost: 4, target: null, minutes: null, at: at(day, "11:00"), fulfilled: null, cancelled: at(day, "11:05"), version: 2 } },
    { redemption: { id: bought, reward: ipad, child: robin, title: "30 minutes of iPad", cost: 3, target: "ipad", minutes: 30, at: at(day, "11:10"), fulfilled: at(day, "11:10"), cancelled: null, version: 1 } },
    { task: { id: cat, kind: "chore", child: robin, title: "Feed the cat", points: 5, days: 127, date: null, steps: [], created: made, archived: null, version: 1 } },
    { task: { id: morning, kind: "routine", child: robin, title: "Morning", points: 8, days: 127, date: null, steps: [{ id: brush, title: "Brush teeth" }, { id: dress, title: "Get dressed" }], created: made, archived: null, version: 3 } },
    { task: { id: books, kind: "chore", child: robin, title: "Return the books", points: 2, days: 0, date: home.today(2), steps: [], created: made, archived: null, version: 1 } },
    { day: { task: cat, day: before, child: robin, points: 5, ticked: [], reason: null, finishes: [yes(paid, "Feed the cat", 5, before)] } },
    { day: { task: cat, day, child: robin, points: 5, ticked: [], reason: null, finishes: [yes(undone, "Feed the cat", 5, day, "08:00"), yes(again, "Feed the cat", 5, day, "09:00")] } },
    { day: { task: morning, day: before, child: robin, points: 8, ticked: [brush, dress], reason: null, finishes: [{ ...yes(routine, "Morning", 8, before, "13:00"), by: "old-user-2" }] } },
    { day: { task: morning, day, child: robin, points: 8, ticked: [brush], reason: "Socks!", finishes: [{ ...yes(id(), "Morning", 8, day, "07:00"), approved: false }] } },
    { entry: { id: paid, child: robin, kind: "award", points: 5, for: { day: { task: cat, day: before } }, title: "Feed the cat", by, at: at(before) } },
    { entry: { id: routine, child: robin, kind: "award", points: 8, for: { day: { task: morning, day: before } }, title: "Morning", by: "old-user-2", at: at(before, "13:00") } },
    { awardRule: { id: house, activity: "build_house", points: 7, dailyLimit: 70, archived: false, version: 2 } },
    { awardRule: { id: book, activity: "read_book", points: 3, dailyLimit: 3, archived: true, version: 1 } },
    { learningLink: { child: robin, provider: "minecraft", account: "Builder_7", at: made } },
    { learningAward: { id: built, event: event.toUpperCase(), child: robin, rule: house, ruleVersion: 1, points: 5, day: before, provider: "minecraft", account: "Builder_7", activity: "build_house" } },
    { learningAward: { id: read, event: id(), child: robin, rule: book, ruleVersion: 1, points: 3, day, provider: "minecraft", account: "Builder_7", activity: "read_book" } },
    { entry: { id: id(), child: robin, kind: "award", points: 5, for: { learningAward: built }, title: "build_house", by: null, at: at(before, "14:00") } },
    { entry: { id: id(), child: robin, kind: "award", points: 3, for: { learningAward: read }, title: "read_book", by: null, at: at(day, "06:00") } },
    { entry: { id: id(), child: robin, kind: "reversal", points: -3, for: { learningAward: read }, title: "read_book", by, at: at(day, "06:30") } },
    { entry: { id: undone, child: robin, kind: "award", points: 5, for: { day: { task: cat, day } }, title: "Feed the cat", by, at: at(day, "08:00") } },
    { entry: { id: back, child: robin, kind: "reversal", points: -5, for: { day: { task: cat, day } }, title: "Feed the cat", by, at: at(day, "08:30") } },
    { entry: { id: again, child: robin, kind: "award", points: 5, for: { day: { task: cat, day } }, title: "Feed the cat", by, at: at(day, "09:00") } },
    { entry: { id: id(), child: robin, kind: "spend", points: -4, for: { redemption: eaten }, title: "Ice cream", by: null, at: at(day, "10:00") } },
    { entry: { id: id(), child: robin, kind: "spend", points: -4, for: { redemption: canceled }, title: "Ice cream", by: null, at: at(day, "11:00") } },
    { entry: { id: id(), child: robin, kind: "refund", points: 4, for: { redemption: canceled }, title: "Ice cream", by, at: at(day, "11:05") } },
    { entry: { id: id(), child: robin, kind: "spend", points: -3, for: { redemption: bought }, title: "30 minutes of iPad", by: null, at: at(day, "11:10") } },
    { time: { child: robin, screen: "ipad", seconds: 90_001 } },
    { time: { child: robin, screen: "tv", seconds: 59 } },
    { time: { child: wren, screen: "ipad", seconds: 61 } },
    { time: { child: wren, screen: "tv", seconds: 62 } },
    { recipe: { id: soup, title: "Soup", servings: 4, ingredients: ["Leeks", "Potatoes"], steps: ["Cook it"], archived: false, version: 3 } },
    { meal: { id: id(), date: home.today(1), slot: "dinner", recipe: soup, version: 1 } },
    { tv: { id: id(), number: 1, name: "Den TV", room: "Den", hours: { start: "18:00", end: "19:00", days: ["sat"] }, created: made } },
    { tv: { id: id(), number: 2, name: "Playroom TV", room: null, hours: null, created: made } },
    { view: { id: id(), name: "Kitchen", cards: [{ kind: "today", size: "full" }], version: 1 } },
    { totals: [{ child: robin, points: 16, ipad: 90_001, tv: 59 }, { child: wren, points: 0, ipad: 61, tv: 62 }] },
  ];
  return { lines, day, before, cat, morning, books, bought, paid, again, house, event, soup };
}

const write = (lines) => lines.map((line) => JSON.stringify(line)).join("\n") + "\n";

async function send(home, file, keep = true) {
  const { status, json } = await world.object("HOUSEHOLD", home.store, { Operator: { Import: { keep } } }, file);
  return { status, body: JSON.parse(json), code: JSON.parse(json).error?.code, words: JSON.parse(json).error?.message };
}

const here = (name) => world.family({ name, adults: [["Olive", `${name.split(" ")[0]}@example.test`.toLowerCase()]], children: ["Robin", "Wren"], started: false });

test("a family arrives with every point and second, and nothing from before can be paid again", async () => {
  const home = await world.family({ name: "Maple House", adults: [["Olive", "olive@example.test"]], children: ["Robin", "Wren"], started: false });
  const { lines, day, before, cat, morning, books, bought, paid, again, house, event, soup } = family(home);
  const [robin, wren] = home.children;
  const empty = await home.everything();

  const tried = await send(home, write(lines), false);
  assert.deepEqual([tried.status, tried.body.match, tried.body.kept], [200, true, false], JSON.stringify(tried.body));
  assert.deepEqual(await home.everything(), empty, "only tried");
  const { status, body } = await send(home, write(lines));
  assert.deepEqual([status, body.match, body.kept, body.byNobodyHere], [200, true, true, 2]);
  assert.deepEqual(body.lines, { awardRule: 2, blockedSites: 1, child: 2, day: 4, entry: 12, hours: 1, learningAward: 2, learningLink: 1, lockMessage: 1, meal: 1, parent: 2, recipe: 1, redemption: 3, reward: 2, task: 3, time: 4, tv: 2, view: 1 });
  assert.equal((await send(home, write(lines))).code, "not_empty", "once");

  await world.object("DIRECTORY", "directory", { Started: { household: home.household, started: true } });
  const adult = await home.as("adult");
  const get = async (path) => (await adult.get(path)).body;
  const history = await get(`/children/${robin}/history`);
  assert.equal(history.balance, 16);
  assert.deepEqual(history.entries.map(({ kind, points }) => [kind, points]), [["redeemed", -3], ["refunded", 4], ["redeemed", -4], ["redeemed", -4], ["earned", 5], ["reversed", -5], ["earned", 5], ["reversed", -3], ["earned", 3], ["earned", 5], ["earned", 8], ["earned", 5]]);
  assert.deepEqual([history.entries.at(-1).at, history.entries.at(-1).by, history.entries.at(-2).by], [at(before), "Olive", undefined]);
  assert.deepEqual((await get("/inbox")).items, []);
  assert.deepEqual((await get("/children?includeArchived=true")).items.map((child) => [child.id === wren, child.archived]), [[true, true], [false, false]]);
  const left = async (child) => home.rows(`SELECT json_array(screen, sum(seconds - used), max(seconds)) AS json FROM credit WHERE child = '${child}' GROUP BY screen ORDER BY screen`);
  assert.deepEqual([await left(robin), await left(wren)], [[["ipad", 90_001, 86_400], ["tv", 59, 59]], [["ipad", 61, 61], ["tv", 62, 62]]]);
  const redemptions = (await get("/redemptions")).redemptions;
  assert.equal(redemptions.find(({ id }) => id === bought).cancellable, false, "its time is in the balance");

  // The day of the move, and the ones before, were paid there or not at all.
  const tick = (task, day) => adult.post(`/today/chores/${task}/complete`, { day });
  for (const late of [before, day, home.today(-1), home.today()]) assert.equal((await tick(cat, late)).body.error.code, "before_first_day", late);
  assert.equal((await get(`/children/${robin}/history`)).balance, 16);
  const list = await get("/today");
  assert.equal(list.startsOn, home.today(1));
  const offered = list.children.flatMap(({ groups }) => groups.flatMap(({ items }) => items)).filter(({ state }) => state === "open");
  assert.deepEqual(offered, [], "what would be refused isn't offered");
  // A parent can still take one back, and then it stays unpaid.
  assert.equal((await adult.post(`/points/${again}/reverse`, {})).status, 200);
  assert.equal((await tick(cat, day)).body.error.code, "before_first_day");
  assert.equal((await adult.post(`/points/${paid}/reverse`, {})).status, 200);
  assert.equal((await get(`/children/${robin}/history`)).balance, 6);

  // A learning app sends again what was paid there, and something new. That has no date, so it counts at once.
  const wanted = { kind: "service", name: "Learning app", scopes: ["learning:award"], childIds: [robin], awardRuleIds: [house] };
  const app = caller(world, { kind: "service", secret: (await adult.made("/credentials", wanted)).secret });
  const did = (sourceEventId) => app.post("/learning/awards", { sourceEventId, externalId: "Builder_7", activityKey: "build_house" });
  const [old, fresh] = [await did(event), await did(id())];
  assert.deepEqual([old.status, old.body.points, old.body.balance, fresh.status, fresh.body.points, fresh.body.balance], [200, 5, 6, 201, 7, 13]);

  assert.deepEqual(await get("/household/web-filter"), { gamePortals: ["portal.example.test"], games: ["game.example.test", "other.example.test"] });
  const { days } = await get(`/meals?week=${home.today(1)}`);
  assert.deepEqual(days.flatMap(({ meals }) => meals.map(({ slot, title, recipeId }) => [slot, title, recipeId])), [["dinner", "Soup", soup]]);
  assert.deepEqual((await get(`/recipes/${soup}`)).ingredients, ["Leeks", "Potatoes"]);
  assert.equal((await adult.post("/tvs", { name: "Attic TV" })).status, 201);
  assert.deepEqual((await get("/tvs")).tvs.map(({ key, name }) => [key, name]).sort(), [["tv-1", "Den TV"], ["tv-2", "Playroom TV"], ["tv-3", "Attic TV"]]);

  // From the next day on it is an ordinary family, with the chore that has a date.
  await home.pass(2 * 86_400);
  const later = await home.as("adult");
  for (const task of [cat, books]) assert.equal((await later.post(`/today/chores/${task}/complete`, {})).status, 200);
  const { body: today } = await later.get("/today");
  assert.deepEqual(today.children.map(({ child }) => child.points), [20]);
  assert.ok(today.children[0].groups.some((group) => group.id === morning && group.items.length === 2));

  // The way back: a parent enters in the app from before what is different here, also once this one has stopped.
  const wall = await home.as("display", { scopes: ["today", "chores:complete"] });
  assert.equal((await wall.post(`/today/chores/${cat}/complete`, { day: home.today(1) })).status, 200, "it waits for a parent");
  const [ice] = (await later.get("/rewards")).body.rewards.filter(({ title }) => title === "Ice cream");
  await later.made(`/children/${robin}/redemptions`, { rewardId: ice.id });
  for (const startNow of [false, true]) assert.equal((await later.post(`/children/${robin}/screen-time/grant`, { minutes: 10, startNow })).status, 200);
  assert.equal((await (await home.as("device")).post(`/children/${robin}/time-requests`)).status, 201);
  const ash = await later.made("/children", { name: "Ash" });
  await world.object("DIRECTORY", "directory", { Started: { household: home.household, started: false } });
  const back = await home.as("adult");
  assert.equal((await back.get("/chores")).body.error.code, "not_started");
  const same = { then: 0, now: 0 };
  assert.deepEqual((await back.get("/household/since-switch")).body, {
    firstDay: home.today(1),
    children: [
      {
        id: robin, name: "Robin", isNew: false, running: true,
        points: { then: 16, now: 16 }, ipadSeconds: { then: 90_001, now: 90_601 }, tvSeconds: { then: 59, now: 59 },
        done: [
          { day: home.today(2), title: "Return the books", kind: "chore", points: 2, paid: true },
          { day: home.today(2), title: "Feed the cat", kind: "chore", points: 5, paid: true },
          { day: home.today(1), title: "Feed the cat", kind: "chore", points: 5, paid: false },
        ],
        rewards: [{ title: "Ice cream", cost: 4, approved: true }],
        asksForTime: true,
      },
      { id: ash.id, name: "Ash", isNew: true, running: false, points: same, ipadSeconds: same, tvSeconds: same, done: [], rewards: [], asksForTime: false },
    ],
  });

  const tables = await home.rows("SELECT json_quote(name) AS json FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE '\\_%' ESCAPE '\\' AND name <> 'sqlite_sequence'");
  const all = await home.everything();
  assert.deepEqual(tables.filter((table) => !NOT_MOVED[table] && !(all[table]?.length > 0)), [], "a table that nobody thought of");

  // A month later the parents' answers are thrown away. The chore with a date is still open in the app from before,
  // and what waits for a parent is in neither total.
  await home.rows("DELETE FROM finish WHERE decided IS NOT NULL");
  const [first] = (await back.get("/household/since-switch")).body.children;
  assert.deepEqual(first.done.map(({ title, points, paid }) => [title, points, paid]), [["Return the books", 2, true], ["Feed the cat", 5, true], ["Feed the cat", 5, false]]);
  await home.pass(31 * 86_400);
  const [month] = (await (await home.as("adult")).get("/household/since-switch")).body.children;
  assert.deepEqual([month.done, month.rewards, month.asksForTime], [
    [
      { day: home.today(2), title: "Return the books", kind: "chore", points: 2, paid: true },
      { day: home.today(1), title: "Feed the cat", kind: "chore", points: 5, paid: false },
    ],
    [{ title: "Ice cream", cost: 4, approved: true }], true,
  ]);
});

test("what doesn't add up leaves nothing", async () => {
  const home = await here("Willow House");
  assert.equal((await (await home.as("adult")).get("/household/since-switch")).status, 404, "nothing to compare with");
  const empty = await home.everything();
  const whole = family(home);
  const [robin, wren] = home.children;
  const is = (kind, test = () => true) => (line) => line[kind] !== undefined && test(line[kind]);
  /** The family's lines, with the first one that `which` finds changed, or taken out. */
  const changed = (which, change) => {
    const at = whole.lines.findIndex(which);
    return whole.lines.toSpliced(at, 1, ...(change ? [structuredClone(change(whole.lines[at]))].flat() : []));
  };
  const total = (change) => changed(is("totals"), ({ totals: [first, second] }) => ({ totals: [{ ...first, ...change }, second] }));
  const more = (kind, test, change) => changed(is(kind, test), (line) => ({ [kind]: { ...line[kind], ...change } }));
  const paidDay = (day) => day.day === whole.before && day.task === whole.cat;
  const wrong = {
    "a point too many": [total({ points: 17 }), "no_match"],
    "a second of iPad time": [total({ ipad: 90_000 }), "no_match"],
    "a second of TV time": [total({ tv: 60 }), "no_match"],
    "a child without a total": [changed(is("totals"), ({ totals: [first] }) => ({ totals: [first] })), "no_match"],
    "a child twice": [changed(is("totals"), ({ totals: [first, second] }) => ({ totals: [first, second, second] })), "no_match"],
    "a lost entry": [changed(is("entry", ({ kind }) => kind === "refund")), "no_match"],
    "a lost second": [changed(is("time", ({ screen }) => screen === "tv")), "no_match"],
    "cut off": [whole.lines.slice(0, -1), "cut_off"],
    "more after the end": [[...whole.lines, whole.lines[1]], "bad_line"],
    "another format": [[{ move: { format: 2 } }, ...whole.lines.slice(1)], "bad_line"],
    "a line it doesn't know": [whole.lines.toSpliced(1, 0, { calendar: { id: id() } }), "bad_line"],
    "a field it doesn't know": [more("task", undefined, { color: "red" }), "bad_line"],
    "a chore that waits for a parent": [more("day", paidDay, { finishes: [{ ...whole.lines.find(is("day", paidDay)).day.finishes[0], approved: null, decided: null }] }), "bad_line"],
    "a reward that waits for a parent": [more("redemption", undefined, { fulfilled: null }), "bad_line"],
    "a chore paid twice": [changed(is("entry"), (line) => [line, { entry: { ...line.entry, id: id() } }]), "already_done"],
    "an entry twice": [changed(is("entry"), (line) => [line, line]), "already_done"],
    "points nobody had": [more("entry", undefined, { kind: "spend", points: -5 }), "not_enough_points"],
    "less taken back than was paid": [more("entry", ({ kind }) => kind === "reversal", { points: -4 }), "not_as_it_was"],
    "somebody else's child": [more("child", undefined, { id: id() }), "unknown_child"],
    "somebody nobody named": [more("entry", undefined, { by: "old-user-3" }), "bad_line"],
    "tomorrow's points": [more("entry", undefined, { at: at(home.today(2)) }), "in_the_future"],
    "a paid day that isn't in it": [changed(is("day", paidDay)), "loose_end"],
    "a sibling's day": [more("day", paidDay, { child: wren }), "loose_end"],
    "a yes with an ID of its own": [more("day", paidDay, { finishes: [{ ...whole.lines.find(is("day", paidDay)).day.finishes[0], id: id() }] }), "loose_end"],
    "a yes that wasn't paid": [changed(is("entry", ({ id }) => id === whole.paid)), "loose_end"],
    "an event that wasn't paid": [changed(is("entry", (entry) => entry.for.learningAward !== undefined)), "loose_end"],
    "an event worth more than was paid": [more("learningAward", undefined, { points: 6 }), "loose_end"],
    "an event paid twice": [changed(is("learningAward"), (line) => [line, { learningAward: { ...line.learningAward, id: id(), event: line.learningAward.event.toLowerCase() } }]), "bad_line"],
    "a website on both lists": [more("blockedSites", undefined, { games: ["portal.example.test"] }), "on_both_lists"],
    "a website that isn't one": [more("blockedSites", undefined, { games: ["cat"] }), "invalid_domain"],
    "a view with a card it can't have": [more("view", undefined, { cards: [{ kind: "tasks", size: "full" }] }), "wrong_card"],
    "two TVs with one number": [more("tv", undefined, { number: 2 }), "bad_line"],
    "a reward that wasn't paid for": [changed(is("entry", (entry) => entry.for.redemption === whole.bought)), "loose_end"],
  };
  for (const [what, [lines, code]] of Object.entries(wrong)) {
    const answer = await send(home, write(lines));
    assert.deepEqual([answer.status, answer.code], [422, code], `${what}: ${answer.words}`);
    assert.match(answer.words, /Nothing was kept/, what);
    for (const said of ["Robin", "cat", "Socks", robin, "example.test"]) assert.ok(!answer.words.includes(said), what);
  }
  assert.equal((await send(home, "x".repeat((16 << 20) + 1))).code, "too_large");
  assert.deepEqual(await home.everything(), empty);

  // Not into a family that uses this server already.
  const start = (started) => world.object("DIRECTORY", "directory", { Started: { household: home.household, started } });
  await start(true);
  assert.equal((await send(home, write(whole.lines))).code, "started");
  await start(false);
  assert.deepEqual(await home.everything(), empty);
  assert.equal((await send(home, write(whole.lines))).status, 200, "and the whole one fits");
});
