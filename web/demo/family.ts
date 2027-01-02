// A made-up family, kept in memory: a reload starts over. The rules are the server's in short
// form, enough to click through; the real ones are in internal/server.
import type { components } from '../src/api/schema.gen';
import { pagesFor } from './pages';
import { creditsNow } from '../src/routes/tv';
import { houseIds } from './house-ids';
import { created, gone, must, ok, on, refuse } from './api';
import { registerClaude } from './claude';
import { registerHelp, type Family } from './help';

type S = components['schemas'];
type Credit = { id: string; source: 'redemption' | 'grant' | 'time_request'; redemptionId?: string; rewardTitle?: string; grantedBy?: string; minutes: number; seconds: number; usedSeconds: number; createdAt: string };
type Occurrence = { state: 'open' | 'pending' | 'complete'; checked: Set<string>; reason?: string };
type Entry = S['HistoryEntry'] & { childId: string; definition?: string };
type Waiting = S['InboxItem'] & { definition?: string; redemptionId?: string };
type Kid = S['Child'] & {
  ipad: Credit[];
  tv: Credit[];
  windows: { id: string; start: number; end: number; banked: boolean }[];
  request?: S['TimeRequest'];
  hours?: S['AllowedHours'];
};
type Tv = S['Tv'] & { openUntil: number | null; session: S['TvSession'] | null; prompt: S['TvPrompt'] | null };

const id = () => crypto.randomUUID();
const minute = 60_000;
const day = 24 * 60 * minute;
const iso = (at = Date.now()) => new Date(at).toISOString();
const parent = 'Sam';
const localDate = (d: Date) => `${String(d.getFullYear())}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export const household: S['Household'] = {
  id: id(),
  name: 'Maple House',
  timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
  version: 1,
};
let parents: S['Adult'][] = [{ id: 'adult-1', email: 'sam@example.test', name: parent, you: true }, { id: 'adult-2', email: 'alex@example.test', name: 'Alex', you: false }];
const me = (): S['Me'] => ({ adult: { id: 'adult-1', email: 'sam@example.test', name: must(parents[0]).name }, household, signedInAt: iso() });

// ---- The children and their day ----------------------------------------------------------

const credit = (minutes: number, source: Credit['source'], more: Partial<Credit> = {}): Credit => ({
  id: id(), source, minutes, seconds: minutes * 60, usedSeconds: 0, createdAt: iso(), ...(source === 'redemption' ? {} : { grantedBy: parent }), ...more,
});
const kid = (name: string, color: S['ProfileColor'], ipad: number, tv: number): Kid => ({
  id: name.toLowerCase(), name, color, archived: false, version: 1, windows: [],
  ipad: ipad ? [credit(ipad, 'grant')] : [],
  tv: tv ? [credit(tv, 'grant')] : [],
});
const abby = kid('Abby', 'sky', 45, 30);
const ezra = kid('Ezra', 'sage', 0, 50);
const noor = kid('Noor', 'lilac', 20, 0);
export const kids: Kid[] = [abby, ezra, noor];
const live = () => kids.filter((k) => !k.archived);
const kidOf = (childId: string) => must(kids.find((k) => k.id === childId));
const publicKid = ({ id: childId, name, color, archived, version }: Kid): S['Child'] => ({ id: childId, name, color, archived, version });
const face = ({ id: childId, name, color }: Kid) => ({ id: childId, name, color });

const everyDay = [0, 1, 2, 3, 4, 5, 6];
const daysOf = (days: number[] | undefined) => (days?.length ? days : everyDay);
const routine = (childId: string, title: string, points: number, steps: string[]): S['Routine'] => ({
  id: id(), childId, title, points, days: everyDay, version: 1, steps: steps.map((s) => ({ id: id(), title: s })),
});
const chore = (childId: string, title: string, points: number): S['Chore'] => ({ id: id(), childId, title, points, days: everyDay, version: 1 });

const abbyMorning = routine('abby', 'Morning', 3, ['Make the bed', 'Brush teeth', 'Get dressed']);
const ezraMorning = routine('ezra', 'Morning', 3, ['Make the bed', 'Brush teeth', 'Pack school bag']);
const noorMorning = routine('noor', 'Morning', 2, ['Get dressed', 'Brush teeth']);
let routines = [
  abbyMorning, ezraMorning, noorMorning,
  routine('abby', 'Bedtime', 3, ['Pajamas on', 'Brush teeth', 'Clothes in the basket', 'Pick a book']),
  routine('noor', 'Bedtime', 2, ['Pajamas on', 'Brush teeth', 'Pick a book']),
];
const feedCat = chore('abby', 'Feed the cat', 4);
const shoes = chore('ezra', 'Put the shoes away', 3);
const table = chore('noor', 'Set the table', 4);
let chores = [
  feedCat, chore('abby', 'Water the plants', 5), chore('abby', 'Empty the dishwasher', 8),
  shoes, chore('ezra', 'Take out the recycling', 6), chore('ezra', 'Vacuum the living room', 10),
  table, chore('noor', 'Put the toys away', 3),
  { ...chore('ezra', 'Rake the leaves', 12), days: [], date: localDate(new Date()) },
  { ...chore('abby', 'Return the library books', 5), days: [], date: localDate(new Date(Date.now() - day)) },
];

const occurrences = new Map<string, Occurrence>([
  [abbyMorning.id, { state: 'complete', checked: new Set() }],
  [feedCat.id, { state: 'pending', checked: new Set() }],
  [ezraMorning.id, { state: 'open', checked: new Set([ezraMorning.steps[0]?.id ?? '']) }],
  [shoes.id, { state: 'open', checked: new Set(), reason: 'Two are still on the stairs. Try again!' }],
  [noorMorning.id, { state: 'pending', checked: new Set() }],
]);
const occurrence = (definition: string): Occurrence => {
  let o = occurrences.get(definition);
  if (!o) occurrences.set(definition, (o = { state: 'open', checked: new Set() }));
  return o;
};

const past = (childId: string, title: string, points: number, daysAgo: number, kind: Entry['kind'] = 'earned'): Entry => ({
  id: id(), childId, at: iso(Date.now() - daysAgo * day), kind, title, points, by: parent,
});
const ledger: Entry[] = [
  { ...past('abby', 'Morning', 3, 0), definition: abbyMorning.id },
  past('abby', 'Empty the dishwasher', 8, 1), past('abby', 'Feed the cat', 4, 1), past('abby', 'Movie night', -30, 2, 'redeemed'), past('abby', 'Helped in the yard', 57, 5),
  past('ezra', 'Take out the recycling', 6, 1), past('ezra', '20 min of iPad', -10, 1, 'redeemed'), past('ezra', 'Vacuum the living room', 22, 4),
  past('noor', 'Set the table', 4, 1), past('noor', 'Put the toys away', 27, 3),
];
const balance = (childId: string) => ledger.reduce((n, e) => (e.childId === childId ? n + e.points : n), 0);
const post = (childId: string, kind: Entry['kind'], title: string, points: number, more: Partial<Entry> = {}) => {
  const e: Entry = { id: id(), childId, at: iso(), kind, title, points, by: parent, ...more };
  ledger.unshift(e);
  return e;
};

let inbox: Waiting[] = [];
const wait = (k: Kid, kind: Waiting['kind'], title: string, more: Partial<Waiting> = {}) => {
  inbox.push({ id: id(), kind, child: face(k), title, submittedAt: iso(), ...more });
};
wait(noor, 'routine', 'Morning', { points: 2, definition: noorMorning.id, submittedAt: iso(Date.now() - 40 * minute) });
wait(abby, 'completion', 'Feed the cat', { points: 4, definition: feedCat.id, submittedAt: iso(Date.now() - 12 * minute) });

const isToday = (at: string) => new Date(at).toDateString() === new Date().toDateString();
const onToday = (d: { days: number[]; date?: string }) => (d.date ? d.date <= localDate(new Date()) : d.days.includes(new Date().getDay()));

function choreItem(c: S['Chore']): S['TodayItem'] {
  const o = occurrences.get(c.id);
  const missed = c.date && c.date < localDate(new Date()) ? { date: c.date } : {};
  return { id: c.id, title: c.title, ...missed, points: c.points, state: o?.state ?? 'open', ...(o?.state === 'open' && o.reason ? { rejectedReason: o.reason } : {}) };
}
function routineGroup(r: S['Routine']): S['TodayGroup'] {
  const o = occurrences.get(r.id);
  const state = o?.state ?? 'open';
  return {
    id: r.id, kind: 'routine', title: r.title, done: state === 'complete', pending: state === 'pending',
    ...(r.points ? { status: `${String(r.points)} points` } : {}),
    items: r.steps.map((s) => ({
      id: s.id, title: s.title,
      state: state !== 'open' ? state : o?.checked.has(s.id) ? 'complete' : 'open',
      ...(state === 'open' && o?.reason ? { rejectedReason: o.reason } : {}),
    })),
  };
}
function todayOf(k: Kid): S['TodayChild'] {
  const groups = routines.filter((r) => r.childId === k.id && onToday(r)).map(routineGroup);
  const items = chores.filter((c) => c.childId === k.id && onToday(c)).map(choreItem).sort((a, b) => (a.date ?? '9').localeCompare(b.date ?? '9')); // missed ones first
  if (items.length) groups.push({ id: k.id, kind: 'chores', title: 'Chores', done: items.every((i) => i.state === 'complete'), pending: false, items });
  const all = groups.flatMap((g) => g.items);
  const earnedToday = ledger.filter((e) => e.childId === k.id && e.at !== undefined && isToday(e.at) && (e.kind === 'earned' || e.kind === 'reversed')).reduce((n, e) => n + e.points, 0);
  return { child: { ...face(k), points: balance(k.id), earnedToday, completed: all.filter((i) => i.state !== 'open').length, total: all.length }, groups };
}

// ---- Rewards -----------------------------------------------------------------------------

const reward = (title: string, cost: number, screen?: { minutes: number; target: S['Target'] }): S['Reward'] => ({
  id: id(), title, cost, available: true, version: 1, kind: screen ? 'screen_time' : 'item', ...screen,
});
let rewards = [
  reward('20 min of iPad', 10, { minutes: 20, target: 'ipad' }), reward('30 min of TV', 12, { minutes: 30, target: 'tv' }), reward('Choose dessert', 15),
  reward('1 hour of iPad', 25, { minutes: 60, target: 'ipad' }), reward('Movie night', 30), reward('Friend sleepover', 80),
];
let redemptions: S['RedemptionRow'][] = [];
const redeem = (k: Kid, r: S['Reward']) => {
  const screen = r.kind === 'screen_time';
  const row: S['RedemptionRow'] = {
    id: id(), child: face(k), title: r.title, cost: r.cost, status: screen ? 'fulfilled' : 'pending', requestedAt: iso(), refundedPoints: 0, cancellable: false, version: 1,
    ...(screen ? { fulfilledAt: iso(), minutes: r.minutes ?? 0, target: r.target ?? 'ipad' } : {}),
  };
  redemptions = [row, ...redemptions];
  post(k.id, 'redeemed', r.title, -r.cost);
  if (screen) (r.target === 'tv' ? k.tv : k.ipad).push(credit(r.minutes ?? 0, 'redemption', { redemptionId: row.id, rewardTitle: r.title }));
  else wait(k, 'redemption', r.title, { points: r.cost, redemptionId: row.id });
  return row;
};
redeem(noor, must(rewards.find((r) => r.title === 'Choose dessert')));

// ---- iPad and TV time --------------------------------------------------------------------

const left = (credits: Credit[]) => credits.reduce((n, c) => n + c.seconds - c.usedSeconds, 0);
function spendFrom(credits: Credit[], seconds: number) {
  for (const c of credits) {
    const take = Math.min(seconds, c.seconds - c.usedSeconds);
    c.usedSeconds += take;
    seconds -= take;
  }
}
function putBack(credits: Credit[], seconds: number) {
  for (const c of [...credits].reverse()) {
    const back = Math.min(seconds, c.usedSeconds);
    c.usedSeconds -= back;
    seconds -= back;
  }
}

function hoursNow(k: Kid): S['HoursNow'] | undefined {
  if (!k.hours) return undefined;
  const hours = k.hours;
  const at = (offset: number, edge: 'start' | 'end') => {
    const d = new Date();
    d.setDate(d.getDate() + offset);
    const [h = 0, m = 0] = (d.getDay() >= 5 ? hours.weekend : hours.schoolNight)[edge].split(':').map(Number);
    return d.setHours(h, m, 0, 0);
  };
  const now = Date.now();
  if (now < at(0, 'start')) return { open: false, opensAt: iso(at(0, 'start')) };
  return now < at(0, 'end') ? { open: true, closesAt: iso(at(0, 'end')) } : { open: false, opensAt: iso(at(1, 'start')) };
}

function screenTime(k: Kid): S['ScreenTime'] {
  const now = Date.now();
  k.windows = k.windows.filter((w) => w.end > now);
  const end = k.windows.at(-1)?.end;
  const credits = k.ipad.filter((c) => c.usedSeconds < c.seconds);
  const hours = hoursNow(k);
  return {
    serverTime: iso(), childId: k.id, bankedSeconds: left(credits), credits, webFilter,
    windows: k.windows.map((w) => ({ id: w.id, startsAt: iso(w.start), endsAt: iso(w.end) })),
    ...(end ? { unlockedUntil: iso(end) } : {}),
    ...(k.hours ? { allowedHours: k.hours } : {}),
    ...(hours ? { hoursNow: hours } : {}),
    ...(k.request ? { timeRequest: k.request } : {}),
  };
}
function run(k: Kid, seconds: number, banked: boolean): S['Spend'] {
  screenTime(k); // drops what has ended
  const start = k.windows.at(-1)?.end ?? Date.now();
  const w = { id: id(), start, end: start + seconds * 1000, banked };
  k.windows.push(w);
  return { seconds, startsAt: iso(w.start), endsAt: iso(w.end), clipped: false };
}
const midnight = () => new Date().setHours(24, 0, 0, 0);

let tvsMade = 0;
const tv = (name: string, room: string | null): Tv => ({
  id: id(), name, room, key: `tv-${String((tvsMade += 1))}`, power: 'off', powerChangedAt: null, openHours: null, version: 1, openUntil: null, session: null, prompt: null,
});
const den = tv('Den TV', null);
const playroom = tv('Playroom TV', null);
let tvs = [den, playroom, tv('Bedroom TV', 'Upstairs')];
let tvHistory: S['TvSession'][] = [];

function charge(t: Tv, reason: NonNullable<S['TvSession']['endReason']>) {
  const s = t.session;
  if (!s) return null;
  const end = Math.min(Date.now(), s.endsAt ? Date.parse(s.endsAt) : Infinity);
  const watched = Math.round((end - Date.parse(s.startedAt)) / 1000);
  const done: S['TvSession'] = { ...s, endedAt: iso(end), endReason: reason, endsAt: null, secondsRemaining: null, watchedSeconds: watched };
  if (s.childId) spendFrom(kidOf(s.childId).tv, watched);
  tvHistory = [done, ...tvHistory];
  t.session = null;
  t.power = 'off';
  return done;
}
/** Ends what has run out since the last call. */
function settle() {
  for (const t of tvs) {
    if (t.session?.endsAt && Date.parse(t.session.endsAt) <= Date.now()) charge(t, 'time_up');
    if (t.openUntil && t.openUntil <= Date.now()) t.openUntil = null;
  }
}
function watch(t: Tv, k: Kid | null): S['TvSession'] {
  charge(t, 'parent_override');
  const seconds = k ? left(k.tv) : null;
  t.prompt = null;
  t.power = 'on';
  t.session = {
    id: id(), tvId: t.id, tvName: t.name, watcher: k ? 'child' : 'parents', childId: k?.id ?? null, childName: k?.name ?? null,
    startedAt: iso(), endedAt: null, endReason: null, endsAt: seconds === null ? null : iso(Date.now() + seconds * 1000), secondsRemaining: seconds, endsWithHours: false, watchedSeconds: 0,
  };
  return t.session;
}
const askWho = (t: Tv, source: S['TvPrompt']['source']) => {
  t.power = 'on';
  t.prompt ??= { id: id(), version: 1, source, createdAt: iso() };
};
const watchingOf = (k: Kid) => tvs.find((t) => t.session?.childId === k.id);
/** What a child has left now: a running session counts down. */
const tvLeft = (k: Kid) => {
  const s = watchingOf(k)?.session;
  return s?.endsAt ? Math.max(0, Math.round((Date.parse(s.endsAt) - Date.now()) / 1000)) : left(k.tv);
};
watch(den, ezra);
askWho(playroom, 'home_assistant');

const tvState = (t: Tv): S['TvState'] => ({
  ...t, open: t.openUntil !== null, openReason: t.openUntil ? 'parent' : null, openHoursNow: null,
  openUntil: t.openUntil ? iso(t.openUntil) : null, openClosesAt: t.openUntil ? iso(t.openUntil) : null,
});
function tvList(which = tvs): S['TvList'] {
  settle();
  return {
    serverTime: iso(),
    tvs: which.map(tvState),
    children: live().map((k) => {
      const hours = hoursNow(k) ?? null;
      const canWatch = tvLeft(k) > 60 && (hours?.open ?? true);
      return { childId: k.id, name: k.name, color: k.color, tvSecondsRemaining: tvLeft(k), watchingTvId: watchingOf(k)?.id ?? null, hours, canWatch, canStartOwn: canWatch && !watchingOf(k) };
    }),
  };
}
const chosen = (body: S['ChosenTvs']) => (body.all ? tvs : tvs.filter((t) => body.tvIds?.includes(t.id)));
const opened = (which: Tv[], endedSessions: S['TvSession'][] = []): S['OpenedTvs'] => ({
  serverTime: iso(), endedSessions, tvs: which.map((t) => ({ id: t.id, name: t.name, openUntil: t.openUntil ? iso(t.openUntil) : null, openClosesAt: t.openUntil ? iso(t.openUntil) : null })),
});

// ---- Pages that are only looked at -------------------------------------------------------

const lockMessage = 'iPad time is over for now.';
let webFilter: S['WebFilter'] = { gamePortals: ['games.example.test'], games: ['blocks.example.test'] };
const recipes: S['Recipe'][] = [
  { id: id(), title: 'Tomato soup', servings: 4, archived: false, version: 1, ingredients: ['1 kg tomatoes', '1 onion', '2 cups stock'], steps: ['Roast the tomatoes and onion.', 'Blend with the stock and warm through.'] },
  { id: id(), title: 'Pancakes', servings: 3, archived: false, version: 1, ingredients: ['2 cups flour', '2 eggs', '1½ cups milk'], steps: ['Whisk everything.', 'Fry in a little butter.'] },
];
const dinners = ['Tomato soup', 'Tacos', 'Pasta with peas', 'Chicken and rice', 'Pizza', 'Leftovers', 'Pancakes'];
const plans = new Map<string, S['Meal'][]>();
function mealsFor(date: string) {
  let meals = plans.get(date);
  if (!meals) {
    meals = [];
    plans.set(date, meals);
  }
  return meals;
}
function mealWeek(week: string | undefined): S['MealWeek'] {
  const start = week ? new Date(`${week}T00:00`) : new Date();
  start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  return {
    weekStart: localDate(start),
    days: dinners.map((_, i) => {
      const date = localDate(new Date(start.getFullYear(), start.getMonth(), start.getDate() + i));
      return { date, meals: mealsFor(date) };
    }),
  };
}
// Tonight and next week are open for a parent's suggestions.
mealWeek(undefined).days.forEach(({ date, meals }, i) => {
  if (date === localDate(new Date())) return;
  const title = must(dinners[i]);
  const recipe = recipes.find((r) => r.title === title);
  meals.push({ id: id(), slot: 'dinner', title, version: 1, ...(recipe ? { recipeId: recipe.id } : {}) });
});
const familyCalendar: S['CalendarRef'] = { id: id(), name: 'Family', color: 'teal' };
const grandparents: S['CalendarRef'] = { id: id(), name: 'Grandparents', color: 'peach' };
const at = (days: number, hour: number) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return iso(d.setHours(hour, 0, 0, 0));
};
const event = (title: string, days: number, hour: number, children: string[]): S['CalendarEventDetail'] => ({
  id: id(), seriesId: id(), title, allDay: false, start: at(days, hour), end: at(days, hour + 1), status: 'confirmed', calendar: familyCalendar, children, recurring: false,
});
const events = [event('Swimming', 0, 16, ['abby']), event('Dentist', 1, 9, ['ezra']), event('Dinner with friends', 2, 18, []), event('Library', 3, 15, ['noor'])];

const family: Family = {
  parents: () => parents, children: live, balance, events, mealWeek, mealsFor,
  addChore: (item) => { chores.push(item); },
};
registerHelp(family);
export const claude = registerClaude({ ...family, chores: () => chores });

on('get', '/auth/me', () => ok(me()));
on('post', '/auth/logout', gone);
on('post', '/auth/logout-others', gone);
on('get', '/household', () => ok(household));
on('patch', '/household', ({ body }) => {
  Object.assign(household, { name: body.name ?? household.name, timeZone: body.timeZone ?? household.timeZone, version: household.version + 1 });
  return ok(household);
});
on('get', '/household/export', () => ok({ about: 'A made-up family', household, children: live() }));
on('get', '/household/since-switch', () =>
  ok({
    firstDay: localDate(new Date(Date.now() - 15 * day)),
    children: live().map((k, at) => ({
      id: k.id, name: k.name, isNew: false, running: k.windows.some((w) => w.end > Date.now()),
      points: { then: 20, now: balance(k.id) },
      ipadSeconds: { then: 0, now: left(k.ipad) },
      tvSeconds: { then: 30 * 60 + 45, now: left(k.tv) },
      done: at > 0 ? [] : [
        { day: localDate(new Date()), title: 'Set the table', kind: 'chore' as const, points: 3, paid: false },
        { day: localDate(new Date(Date.now() - day)), title: 'Feed the cat', kind: 'chore' as const, points: 5, paid: true },
        { day: localDate(new Date(Date.now() - 12 * day)), title: 'Water the plants', kind: 'chore' as const, points: 2, paid: false },
      ],
      rewards: at > 0 ? [] : [{ title: 'Ice cream', cost: 10, approved: false }],
      asksForTime: at === 0,
    })),
  }),
);
on('get', '/household/web-filter', () => ok(webFilter));
on('put', '/household/web-filter', ({ body }) => ok((webFilter = body)));
on('get', '/meals', ({ query }) => ok(mealWeek(query.week)));
on('put', '/meals/{date}/{slot}', ({ path, body }) => {
  const meals = mealsFor(path.date);
  const old = meals.find((m) => m.slot === path.slot);
  if ((old?.version ?? 0) !== body.expectedVersion) return stale('meal');
  const { expectedVersion, ...fields } = body;
  const title = fields.title ?? must(recipes.find((r) => r.id === fields.recipeId)).title;
  const next = { ...fields, title, slot: path.slot, version: expectedVersion + 1, id: old?.id ?? id() };
  if (old) meals.splice(meals.indexOf(old), 1, next);
  else meals.push(next);
  return ok(next);
});
on('delete', '/meals/{date}/{slot}', ({ path, query }) => {
  const meals = mealsFor(path.date);
  const meal = must(meals.find((m) => m.slot === path.slot));
  if (meal.version !== Number(query.expectedVersion)) return stale('meal');
  meals.splice(meals.indexOf(meal), 1);
  return gone();
});
on('get', '/recipes', () => ok({ recipes: recipes.map(({ id: recipeId, title, servings, archived }) => ({ id: recipeId, title, servings, archived })) }));
on('get', '/recipes/{recipeId}', ({ path }) => ok(must(recipes.find((r) => r.id === path.recipeId))));
on('get', '/calendar', () => ok({ events, outdated: [{ calendar: grandparents, lastSyncAt: iso(Date.now() - 5 * 60 * minute) }] }));
on('get', '/calendar/events/{eventId}', ({ path }) => ok(must(events.find((e) => e.id === path.eventId))));
let calendars: S['CalendarSource'][] = [
  { ...familyCalendar, provider: 'ics', madeBy: { id: 'adult-2', name: 'Alex' }, showOnDisplay: true, status: 'ok', lastSyncAt: iso(), version: 1 },
  { ...grandparents, provider: 'house', houseKey: 'grandparents', showOnDisplay: true, status: 'error', error: 'house_silent', lastSyncAt: iso(Date.now() - 5 * 60 * minute), version: 1 },
];
on('get', '/calendars', () => ok({ calendars }));
on('post', '/calendars/house', ({ body: { key, ...body } }) => {
  if (calendars.some((c) => c.houseKey === key)) return refuse(409, 'calendar_exists', 'Another calendar is already sent under that name.');
  const c: S['CalendarSource'] = { id: id(), ...body, provider: 'house', houseKey: key, status: 'ok', version: 1 };
  calendars = [...calendars, c];
  return created(c);
});
on('delete', '/calendars/{calendarId}', ({ path }) => {
  calendars = calendars.filter((c) => c.id !== path.calendarId);
  return gone();
});

const tile = (label: string, key: string, kind: S['HomeTileKind'], value: string, minutesAgo: number): S['HomeTile'] => ({
  id: id(), key, label, kind, value, at: iso(Date.now() - minutesAgo * minute), oldAt: iso(Date.now() + (30 - minutesAgo) * minute), version: 1,
});
let tiles = [
  tile('Kitchen', 'kitchen-temperature', 'fahrenheit', '70.5', 2), tile('Outside', 'outside-temperature', 'fahrenheit', '34', 2),
  tile('Back door', 'back-door', 'door', 'open', 1), tile('Washing machine', 'washer', 'appliance', 'on', 95),
];
const keyTaken = () => refuse(409, 'key_taken', 'Another tile is already sent under that name.');
on('get', '/home/tiles', () => ok({ serverTime: iso(), tiles }));
on('post', '/home/tiles', ({ body }) => {
  if (tiles.some((t) => t.key === body.key)) return keyTaken();
  const t: S['HomeTile'] = { id: id(), ...body, version: 1 };
  tiles = [...tiles, t];
  return created(t);
});
on('put', '/home/tiles/{tileId}', ({ path, body: { expectedVersion, ...body } }) => {
  const t = must(tiles.find((x) => x.id === path.tileId));
  if (t.version !== expectedVersion) return stale('tile');
  if (tiles.some((x) => x !== t && x.key === body.key)) return keyTaken();
  const same = t.key === body.key && t.kind === body.kind; // otherwise the value was something else's
  const next: S['HomeTile'] = { ...(same ? t : { id: t.id }), ...body, version: t.version + 1 };
  tiles = tiles.map((x) => (x.id === t.id ? next : x));
  return ok(next);
});
on('delete', '/home/tiles/{tileId}', ({ path }) => {
  tiles = tiles.filter((t) => t.id !== path.tileId);
  return gone();
});
on('get', '/calendar/google/connections', () => ok({ enabled: false, connections: [] }));
let keys: S['Credential'][] = [{ id: 'key-1', kind: 'service', name: 'House', scopes: ['tv:gate'], allChildren: true, childIds: [], awardRuleIds: [], madeBy: { id: 'adult-2', name: 'Alex' }, createdAt: iso(Date.now() - 30 * day) }];
on('get', '/credentials', () => ok({ items: keys }));
on('get', '/learning/rules', () => ok({ rules: [{ id: 'rule-1', activityKey: 'reading', points: 3, dailyLimit: 12, version: 1, archived: false }] }));
on('get', '/learning/links', () => ok({ links: [] }));
const kitchenView: S['View'] = { id: id(), name: 'Kitchen', mine: false, version: 1, cards: [{ kind: 'today', size: 'full' }, { kind: 'calendar', size: 'half' }, { kind: 'meals', size: 'half' }, { kind: 'home', size: 'full' }, { kind: 'tvs', size: 'full' }] };
const houseCard = (card: keyof typeof houseIds): S['ViewCard'] => ({ kind: 'house', houseCardId: houseIds[card], size: 'half' });
const deskView: S['View'] = {
  id: id(), name: 'Office', version: 1, mine: true, cards: [
    houseCard('cameras'), houseCard('bolt'), houseCard('garage'), houseCard('alarm'),
    { kind: 'tasks', size: 'half' }, { kind: 'hours', size: 'half' }, { kind: 'training', size: 'full' },
  ],
};
let views: S['View'][] = [kitchenView, deskView, { id: id(), name: 'Hallway', mine: false, version: 1, cards: [{ kind: 'calendar', size: 'full' }, houseCard('lamps')] }];
const wall: S['Display'] = { id: 'wall', name: 'Kitchen wall', scopes: ['today', 'tv', 'calendar', 'meals', 'home'], viewIds: [], madeBy: { id: 'adult-1', name: parent }, createdAt: iso(Date.now() - 30 * day), expiresAt: iso(Date.now() + 370 * day) };
const desk: S['Display'] = {
  ...wall, id: 'desk', name: 'Office screen', owner: { id: me().adult.id, name: parent }, viewIds: [deskView.id],
};
let display = wall;
export const selectDisplay = (office: boolean) => { display = office ? desk : wall; };
export const ownDisplay = () => display.owner?.id === me().adult.id;
on('get', '/displays', () => ok([wall, desk]));
on('put', '/displays/{displayId}/views', ({ path, body: { viewIds } }) => {
  const chosen = must([wall, desk].find(d => d.id === path.displayId));
  if (viewIds.some(viewId => must(views.find(v => v.id === viewId)).mine && chosen.owner?.id !== me().adult.id)) {
    return refuse(422, 'not_your_display', 'Only your own screen can show your private pages.');
  }
  chosen.viewIds = viewIds;
  return ok(chosen);
});
on('get', '/views', () => ok({ views }));
const privateOnFamily = (cards: S['ViewCard'][], mine = false) => !mine && cards.some(c => ['tasks', 'hours', 'training'].includes(c.kind));
on('post', '/views', ({ body }) => {
  if (privateOnFamily(body.cards, body.mine)) return refuse(422, 'wrong_card', 'This card is only for you.');
  const v = { id: id(), ...body, mine: body.mine ?? false, version: 1 };
  views = [...views, v];
  return created(v);
});
on('put', '/views/{viewId}', ({ path, body: { expectedVersion, ...body } }) => {
  const v = must(views.find((x) => x.id === path.viewId));
  if (v.version !== expectedVersion) return stale('view');
  if (privateOnFamily(body.cards, v.mine)) return refuse(422, 'wrong_card', 'This card is only for you.');
  const next = { id: v.id, ...body, mine: v.mine, version: v.version + 1 };
  views = views.map((x) => (x.id === v.id ? next : x));
  return ok(next);
});
on('delete', '/views/{viewId}', ({ path }) => {
  views = views.filter((v) => v.id !== path.viewId);
  for (const screen of [wall, desk]) screen.viewIds = screen.viewIds.filter(v => v !== path.viewId);
  return gone();
});
on('get', '/devices', () =>
  ok({
    devices: live().map((k, i) => ({ id: `ipad-${k.id}`, name: `${k.name}’s iPad`, platform: 'ios', child: face(k), pairedAt: iso(Date.now() - 20 * day), lastSeenAt: iso(Date.now() - 2 * minute), ...(i === 0 && { appEndsAt: iso(Date.now() + 12 * day) }), lock: i === 1 ? { state: 'no_permission', since: iso(Date.now() - 50 * minute) } : { state: 'locked', since: iso(Date.now() - 50 * minute) } })),
    lockMessage: null,
    defaultLockMessage: lockMessage,
  }),
);

let phones: S['PhoneSession'][] = [['phone-1', 'adult-1', 'Sam’s iPhone', 2] as const, ['phone-2', 'adult-2', 'Alex’s iPhone', 90] as const].map(([phoneId, adultId, name, minutesAgo]) => ({
  id: phoneId, adultId, adultName: must(parents.find((p) => p.id === adultId)).name, name, current: false, pushRegistered: true,
  createdAt: iso(Date.now() - 12 * day), expiresAt: iso(Date.now() + 78 * day), lastUsedAt: iso(Date.now() - minutesAgo * minute),
}));
on('get', '/phones', () => ok({ items: phones }));
on('delete', '/phones/{phoneSessionId}', ({ path }) => {
  must(phones.find((p) => p.id === path.phoneSessionId));
  phones = phones.filter((p) => p.id !== path.phoneSessionId);
  return gone();
});
let mutedUntil: string | null = null;
on('get', '/push/mute', () => ok({ mutedUntil }));
on('put', '/push/mute', ({ body }) => {
  mutedUntil = body.until;
  return ok({ mutedUntil });
});

// ---- Children, chores, routines, rewards -------------------------------------------------

const stale = (what: string) => refuse(409, 'version_conflict', `This ${what} changed since you opened it. Check it and save again.`);

on('get', '/adults', () => ok({ items: parents }));
on('post', '/adults', ({ body }) => {
  const p = { id: id(), ...body, you: false };
  parents = [...parents, p];
  return created(p);
});
on('put', '/adults/{adultId}', ({ path, body }) => {
  const p = { ...must(parents.find((x) => x.id === path.adultId)), ...body };
  parents = parents.map((x) => (x.id === p.id ? p : x));
  return ok(p);
});
on('delete', '/adults/{adultId}', ({ path, query }) => {
  if (query.withMade) {
    keys = keys.filter((k) => k.madeBy?.id !== path.adultId);
    calendars = calendars.filter((c) => c.madeBy?.id !== path.adultId);
  }
  parents = parents.filter((x) => x.id !== path.adultId);
  return gone();
});
on('get', '/children', ({ query }) => ok({ items: (query.includeArchived ? kids : live()).map(publicKid) }));
on('get', '/children/{childId}', ({ path }) => ok(publicKid(kidOf(path.childId))));
on('post', '/children', ({ body }) => {
  const colors: S['ProfileColor'][] = ['peach', 'teal', 'butter', 'rose', 'sand'];
  const k = { ...kid(body.name.trim(), body.color ?? colors[kids.length % colors.length] ?? 'sand', 0, 0), id: id() };
  kids.push(k);
  return created(publicKid(k));
});
on('patch', '/children/{childId}', ({ path, body }) => {
  const k = kidOf(path.childId);
  if (k.version !== body.expectedVersion) return stale('child');
  Object.assign(k, { name: body.name.trim(), archived: body.archived, version: k.version + 1 });
  return ok(publicKid(k));
});

const seen = (c: S['Chore']): S['Chore'] => {
  if (!c.date) return c;
  const state = occurrences.get(c.id)?.state ?? 'open';
  return { ...c, dateState: state === 'open' && c.date < localDate(new Date()) ? 'missed' : state };
};
on('get', '/chores', () => ok(chores.map(seen)));
on('post', '/chores', ({ body }) => {
  const c = { ...chore(kidOf(body.childId).id, body.title.trim(), body.points), days: body.date ? [] : daysOf(body.days), ...(body.date ? { date: body.date } : {}) };
  chores = [...chores, c];
  return created(seen(c));
});
on('put', '/chores/{choreId}', ({ path, body: { expectedVersion, ...body } }) => {
  const c = must(chores.find((x) => x.id === path.choreId));
  if (c.version !== expectedVersion) return stale('chore');
  if (body.date !== c.date) occurrences.delete(c.id); // another date asks for it again
  const next: S['Chore'] = { id: c.id, ...body, days: body.date ? [] : daysOf(body.days), version: c.version + 1 };
  chores = chores.map((x) => (x.id === c.id ? next : x));
  return ok(seen(next));
});
on('delete', '/chores/{choreId}', ({ path }) => {
  chores = chores.filter((c) => c.id !== path.choreId);
  return gone();
});

on('get', '/routines', () => ok(routines));
on('post', '/routines', ({ body }) => {
  const r = { ...routine(kidOf(body.childId).id, body.title.trim(), body.points, body.steps), days: daysOf(body.days) };
  routines = [...routines, r];
  return created(r);
});
on('put', '/routines/{routineId}', ({ path, body: { expectedVersion, ...body } }) => {
  const r = must(routines.find((x) => x.id === path.routineId));
  if (r.version !== expectedVersion) return stale('routine');
  const next = { ...r, ...body, days: daysOf(body.days), steps: body.steps.map((s) => ({ id: s.id ?? id(), title: s.title })), version: r.version + 1 };
  routines = routines.map((x) => (x.id === r.id ? next : x));
  return ok(next);
});
on('delete', '/routines/{routineId}', ({ path }) => {
  routines = routines.filter((r) => r.id !== path.routineId);
  return gone();
});

on('get', '/rewards', () => ok({ rewards: [...rewards].sort((a, b) => a.cost - b.cost) }));
on('post', '/rewards', ({ body }) => {
  const r = reward(body.title.trim(), body.cost, body.kind === 'screen_time' ? { minutes: body.minutes ?? 20, target: body.target ?? 'ipad' } : undefined);
  rewards = [...rewards, r];
  return created(r);
});
on('put', '/rewards/{rewardId}', ({ path, body }) => {
  const r = must(rewards.find((x) => x.id === path.rewardId));
  if (r.version !== body.expectedVersion) return stale('reward');
  const screen = body.kind === 'screen_time' ? { minutes: body.minutes ?? 20, target: body.target ?? r.target ?? 'ipad' } : undefined;
  const next = { ...reward(body.title.trim(), body.cost, screen), id: r.id, available: body.available, version: r.version + 1 };
  rewards = rewards.map((x) => (x.id === r.id ? next : x));
  return ok(next);
});
on('delete', '/rewards/{rewardId}', ({ path }) => {
  rewards = rewards.filter((r) => r.id !== path.rewardId);
  return gone();
});

// ---- The day, points and the inbox -------------------------------------------------------

/** On a child's iPad (`/kid?child=…`), who it belongs to. */
let deviceChild: string | null = null;
export const setDeviceChild = (childId: string | null) => { deviceChild = childId; };

on('get', '/device/session', () => {
  const k = kidOf(deviceChild ?? '');
  return ok({ child: publicKid(k), household: { ...household, lockMessage }, expiresAt: iso(Date.now() + day) });
});
on('get', '/display/session', () => {
  const here = (card: S['ViewCard']) => !card.childId || live().some((k) => k.id === card.childId);
  const pages = pagesFor(display, views, me().adult.id).map(page => ({ ...page, cards: page.cards.filter(here) }));
  return ok({ household, scopes: display.scopes, ...(display.owner && { ownerId: display.owner.id }), ...(pages.length && { pages }) });
});
on('get', '/today', () => ok({ householdDay: localDate(new Date()), serverTime: iso(), children: live().filter((k) => !deviceChild || k.id === deviceChild).map(todayOf) }));

const alreadyDone = () => refuse(409, 'already_done', 'That’s already done today.');
on('post', '/today/chores/{choreId}/complete', ({ path }) => {
  const c = must(chores.find((x) => x.id === path.choreId));
  const o = occurrence(c.id);
  if (o.state !== 'open') return alreadyDone();
  o.state = 'pending';
  wait(kidOf(c.childId), 'completion', c.title, { points: c.points, definition: c.id });
  return ok(choreItem(c));
});
on('post', '/today/routines/{routineId}/steps/{stepId}/check', ({ path }) => {
  const r = must(routines.find((x) => x.id === path.routineId));
  const o = occurrence(r.id);
  if (o.state !== 'open') return alreadyDone();
  o.checked.add(path.stepId);
  if (r.steps.every((s) => o.checked.has(s.id))) {
    o.state = 'pending';
    wait(kidOf(r.childId), 'routine', r.title, { points: r.points, definition: r.id });
  }
  return ok(routineGroup(r));
});

on('get', '/children/{childId}/history', ({ path }) => ok({ balance: balance(path.childId), entries: ledger.filter((e) => e.childId === path.childId) }));
on('post', '/points/{entryId}/reverse', ({ path, body }) => {
  const e = must(ledger.find((x) => x.id === path.entryId));
  if (e.reversedBy) return refuse(409, 'already_reversed', 'Those points were already taken back.');
  if (balance(e.childId) < e.points) return refuse(409, 'points_spent', 'Those points are already spent, so they can’t be taken back.');
  const back = post(e.childId, 'reversed', e.title, -e.points, { reverses: e.id, ...(body.reason ? { reason: body.reason } : {}) });
  e.reversedBy = back.id;
  if (e.definition) occurrences.delete(e.definition);
  return ok(back);
});

on('post', '/children/{childId}/points', ({ path, body }) => {
  const { id: childId } = kidOf(path.childId);
  if (balance(childId) + body.points < 0) return refuse(409, 'not_enough_points', 'Not enough points for that yet.');
  return created(post(childId, 'corrected', 'Correction', body.points, { reason: body.reason }));
});

on('get', '/inbox', () => ok({ items: inbox.filter((i) => !kidOf(i.child.id).archived), tvs: tvList(tvs.filter((t) => t.prompt)) }));
const take = (itemId: string) => {
  const item = must(inbox.find((i) => i.id === itemId));
  inbox = inbox.filter((i) => i.id !== itemId);
  return item;
};
const updateRow = (redemptionId: string, change: Partial<S['RedemptionRow']>) => {
  const row = must(redemptions.find((r) => r.id === redemptionId));
  return Object.assign(row, change, { version: row.version + 1 });
};
on('post', '/inbox/{itemId}/approve', ({ path }) => {
  const item = take(path.itemId);
  if (item.redemptionId) updateRow(item.redemptionId, { status: 'approved', cancellable: true });
  if (item.definition) {
    occurrence(item.definition).state = 'complete';
    if (item.points) post(item.child.id, 'earned', item.title, item.points, { definition: item.definition });
  }
  return ok({ id: item.id, state: 'approved' });
});
on('post', '/inbox/{itemId}/reject', ({ path, body }) => {
  const item = take(path.itemId);
  if (item.redemptionId) {
    const row = updateRow(item.redemptionId, { status: 'rejected', refundedPoints: item.points ?? 0 });
    post(item.child.id, 'refunded', row.title, row.cost, body.reason ? { reason: body.reason } : {});
  }
  if (item.definition) occurrences.set(item.definition, { state: 'open', checked: new Set(), ...(body.reason ? { reason: body.reason } : {}) });
  return ok({ id: item.id, state: 'rejected' });
});
on('post', '/inbox/{itemId}/answer', ({ path, body }) => {
  const item = take(path.itemId);
  const k = kidOf(item.child.id);
  const yes = body.choice !== 'no';
  if (yes) run(k, body.choice === '30min' ? 1800 : body.choice === '1h' ? 3600 : Math.round((midnight() - Date.now()) / 1000), false);
  const until = k.windows.at(-1)?.end;
  k.request = { id: item.id, askedAt: item.submittedAt, decidedAt: iso(), state: yes ? 'approved' : 'declined', choice: body.choice, ...(yes && until ? { grantedUntil: iso(until) } : {}) };
  return ok({ id: item.id, state: yes ? 'approved' : 'rejected', timeRequest: k.request });
});

on('post', '/children/{childId}/redemptions', ({ path, body }) => {
  const k = kidOf(path.childId);
  const r = must(rewards.find((x) => x.id === body.rewardId));
  if (body.expectedCost !== undefined && body.expectedCost !== r.cost) return refuse(409, 'price_changed', 'This costs something else now. Look at the new price first.');
  if (!r.available) return refuse(409, 'reward_unavailable', 'That reward isn’t available right now.');
  if (balance(k.id) < r.cost) return refuse(409, 'not_enough_points', 'Not enough points for that yet.');
  const row = redeem(k, r);
  return created({ id: row.id, status: row.status });
});
on('get', '/redemptions', ({ query }) => ok({ redemptions: redemptions.filter((r) => !query.status || r.status === query.status) }));
on('post', '/redemptions/{redemptionId}/fulfil', ({ path }) => ok(updateRow(path.redemptionId, { status: 'fulfilled', fulfilledAt: iso(), cancellable: false })));
on('post', '/redemptions/{redemptionId}/cancel', ({ path }) => {
  const row = updateRow(path.redemptionId, { status: 'cancelled', cancelledAt: iso(), cancellable: false });
  row.refundedPoints = row.cost;
  post(row.child.id, 'refunded', row.title, row.cost);
  return ok(row);
});

// ---- iPad time ---------------------------------------------------------------------------

on('get', '/children/{childId}/screen-time', ({ path }) => ok(screenTime(kidOf(path.childId))));
on('post', '/children/{childId}/screen-time/spend', ({ path, body }) => {
  const k = kidOf(path.childId);
  if (hoursNow(k)?.open === false) return refuse(409, 'outside_hours', 'iPad time is closed right now.');
  const seconds = Math.min(body.minutes * 60, left(k.ipad));
  if (seconds <= 0) return refuse(409, 'nothing_banked', 'No iPad time left to use.');
  spendFrom(k.ipad, seconds);
  const spend = run(k, seconds, true);
  return ok({ spend, screenTime: screenTime(k) });
});
on('post', '/children/{childId}/screen-time/grant', ({ path, body }) => {
  const k = kidOf(path.childId);
  (body.target === 'tv' ? k.tv : k.ipad).push(credit(body.minutes, 'grant'));
  const session = body.target === 'tv' ? watchingOf(k)?.session : null;
  if (session?.endsAt) session.endsAt = iso(Date.parse(session.endsAt) + body.minutes * 60_000);
  if (body.startNow) {
    spendFrom(k.ipad, body.minutes * 60);
    run(k, body.minutes * 60, true);
  }
  return ok({ screenTime: screenTime(k) });
});
on('post', '/children/{childId}/screen-time/end', ({ path, body }) => {
  const k = kidOf(path.childId);
  const now = Date.now();
  const scope = body.scope ?? 'now';
  const cut = k.windows.filter((w) => w.end > now && (scope === 'now' || w.start > now));
  if (!cut.length) return refuse(409, 'nothing_to_end', 'No iPad time is running or queued.');
  const seconds = (ws: typeof cut) => ws.reduce((n, w) => n + Math.round((w.end - Math.max(now, w.start)) / 1000), 0);
  const cutSeconds = seconds(cut);
  const refundedSeconds = body.refund === false ? 0 : seconds(cut.filter((w) => w.banked));
  putBack(k.ipad, refundedSeconds);
  k.windows = k.windows.filter((w) => !cut.includes(w));
  return ok({ scope, windows: cut.length, cutSeconds, refundedSeconds, forfeitedSeconds: cutSeconds - refundedSeconds, screenTime: screenTime(k) });
});
on('post', '/children/{childId}/screen-time/credits/{creditId}/forfeit', ({ path }) => {
  const k = kidOf(path.childId);
  const c = must(k.ipad.find((x) => x.id === path.creditId));
  k.ipad = k.ipad.filter((x) => x !== c);
  return ok({ forfeitedSeconds: c.seconds - c.usedSeconds, screenTime: screenTime(k) });
});
on('put', '/children/{childId}/allowed-hours', ({ path, body }) => {
  const k = kidOf(path.childId);
  if (body.allowedHours) k.hours = body.allowedHours;
  else delete k.hours;
  return ok(screenTime(k));
});
on('post', '/children/{childId}/time-requests', ({ path }) => {
  const k = kidOf(path.childId);
  if (k.request?.state === 'pending') return ok(k.request);
  wait(k, 'time_request', 'More iPad time');
  k.request = { id: must(inbox.at(-1)).id, state: 'pending', askedAt: iso() };
  return created(k.request);
});

// ---- TVs ---------------------------------------------------------------------------------

const tvOf = (tvId: string) => {
  settle();
  return must(tvs.find((t) => t.id === tvId));
};
const plainTv = ({ id: tvId, name, room, key, power, powerChangedAt, openHours, version }: Tv): S['Tv'] => ({ id: tvId, name, room, key, power, powerChangedAt, openHours, version });

on('get', '/tvs', () => ok(tvList()));
on('get', '/tvs/history', () => {
  settle();
  return ok({ sessions: [...tvs.flatMap((t) => (t.session ? [t.session] : [])), ...tvHistory], openings: [] });
});
on('get', '/tvs/display', () => {
  const list = tvList();
  return ok({
    serverTime: list.serverTime,
    tvs: list.tvs.map((t) => ({
      id: t.id, name: t.name, room: t.room, power: t.power, asking: t.prompt !== null, openClosesAt: t.openClosesAt, openUntil: t.openUntil,
      session: t.session && { watcher: t.session.watcher, childId: t.session.childId, childName: t.session.childName, endsAt: t.session.endsAt, secondsRemaining: t.session.secondsRemaining },
    })),
  });
});
on('post', '/tvs', ({ body }) => {
  const t: Tv = { ...tv(body.name, body.room ?? null), openHours: body.openHours ?? null };
  tvs = [...tvs, t];
  return created(plainTv(t));
});
on('put', '/tvs/{tvId}', ({ path, body: { expectedVersion, ...body } }) => {
  const t = tvOf(path.tvId);
  if (t.version !== expectedVersion) return stale('TV');
  Object.assign(t, body, { version: t.version + 1 });
  return ok(plainTv(t));
});
on('delete', '/tvs/{tvId}', ({ path }) => {
  charge(tvOf(path.tvId), 'parent_ended');
  tvs = tvs.filter((t) => t.id !== path.tvId);
  return gone();
});
on('post', '/tvs/open', ({ body }) => {
  const which = chosen(body);
  const ended = which.flatMap((t) => charge(t, 'parent_override') ?? []);
  for (const t of which) {
    t.prompt = null;
    t.power = 'on';
    t.openUntil = body.duration === 'all_day' ? midnight() : Date.now() + (body.duration === '1h' ? 60 : 120) * minute;
  }
  return ok(opened(which, ended));
});
on('post', '/tvs/extend', ({ body }) => {
  const which = chosen(body);
  for (const t of which) t.openUntil = (t.openUntil ?? Date.now()) + 60 * minute;
  return ok(opened(which));
});
on('post', '/tvs/close', ({ body }) => {
  const which = chosen(body);
  for (const t of which) Object.assign(t, { openUntil: null, power: 'off' });
  return ok(opened(which));
});
on('post', '/tvs/{tvId}/session/end', ({ path }) => ok({ session: charge(tvOf(path.tvId), 'parent_ended') }));
on('post', '/tvs/{tvId}/done', ({ path }) => ok({ session: charge(tvOf(path.tvId), 'done') }));
on('post', '/tvs/{tvId}/ask', ({ path }) => {
  const t = tvOf(path.tvId);
  if (t.session ?? t.openUntil) return ok({ on: true, asking: false });
  askWho(t, 'display');
  return ok({ on: false, asking: true });
});
on('post', '/tv-prompts/{promptId}/answer', ({ path, body }) => {
  const t = must(tvs.find((x) => x.prompt?.id === path.promptId));
  if (body.answer === 'not_now') {
    Object.assign(t, { prompt: null, power: 'off' });
    return ok({ prompt: { id: path.promptId, version: 2, state: 'dismissed' }, session: null });
  }
  const session = watch(t, body.answer === 'child' ? kidOf(body.childId ?? '') : null);
  return ok({ prompt: { id: path.promptId, version: 2, state: 'answered' }, session });
});
function childTv(k: Kid): S['ChildTv'] {
  settle();
  const t = watchingOf(k);
  return {
    serverTime: iso(), secondsRemaining: tvLeft(k), hours: hoursNow(k) ?? null,
    credits: k.tv.flatMap(({ source, ...c }) => (c.usedSeconds < c.seconds && source !== 'time_request' ? [{ ...c, source }] : [])),
    waiting: tvs.filter((x) => x.prompt).map((x) => ({ tvId: x.id, tvName: x.name, room: x.room })),
    watching: t?.session?.endsAt ? { tvId: t.id, tvName: t.name, endsAt: t.session.endsAt, secondsRemaining: tvLeft(k), endsWithHours: false } : null,
  };
}
on('get', '/children/{childId}/tv', ({ path }) => ok(childTv(kidOf(path.childId))));
on('post', '/children/{childId}/tv/credits/{creditId}/forfeit', ({ path }) => {
  const k = kidOf(path.childId);
  const now = must(creditsNow(childTv(k)).find((x) => x.id === path.creditId));
  const forfeitedSeconds = now.seconds - now.usedSeconds;
  must(k.tv.find((x) => x.id === now.id)).seconds -= forfeitedSeconds;
  const t = watchingOf(k);
  if (t?.session?.endsAt) t.session.endsAt = iso(Date.parse(t.session.endsAt) - forfeitedSeconds * 1000);
  if (t && tvLeft(k) <= 0) charge(t, 'time_up');
  return ok({ forfeitedSeconds, tv: childTv(k) });
});
on('post', '/children/{childId}/tv/watch', ({ path, body }) => {
  const k = kidOf(path.childId);
  if (tvLeft(k) <= 60 || watchingOf(k)) return refuse(409, 'no_tv_time', 'Not enough TV time left. It takes more than a minute to start.');
  return ok(watch(tvOf(body.tvId), k));
});
