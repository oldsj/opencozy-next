// The parent's Claude is separate from AI help. Both suggest things for
// the same made-up family. No suggestion writes to its plan on arrival.
import type { components } from '../src/api/schema.gen';
import { addDays } from '../src/routes/calendar';
import type { Claude, Entry, Proposal } from '../src/routes/claude/state';
import { TERMS } from '../src/routes/claude/terms';
import { gone, must, ok, on, refuse } from './api';
import { nextDinners, saturdayChores, type Family } from './help';

type Chore = components['schemas']['Chore'];
type Home = Family & { chores: () => Chore[] };
export type Example = 'dinners' | 'chores' | 'trouble';

const id = () => crypto.randomUUID();
const today = () => new Date().toLocaleDateString('en-CA');
const week = 7 * 86_400_000;

function overlaps(chore: Chore, entry: Entry) {
  if (chore.date && entry.date) return chore.date === entry.date;
  const days = (item: Chore | Entry) => item.date ? [new Date(item.date).getUTCDay()] : item.days;
  const a = days(chore);
  const b = days(entry);
  return !a?.length || !b?.length || a.some((day) => b.includes(day));
}

function problem(family: Home, item: Entry): Entry['problem'] {
  if (item.date && item.date < today()) return 'day_over';
  if (item.kind === 'meal') {
    if (family.mealsFor(must(item.date)).some((m) => m.slot === item.slot)) return 'slot_taken';
  } else {
    if (!family.children().some((k) => k.id === item.childId)) return 'child_gone';
    if (family.chores().some((c) => c.childId === item.childId && c.title === item.title && overlaps(c, item))) return 'already_there';
  }
  return item.problem;
}

function trouble(family: Home): Entry[] {
  const date = today();
  const taken = family.mealWeek(date).days.find((d) => d.date >= date && d.meals.some((m) => m.slot === 'dinner'));
  const chore = family.chores().find((c) => !c.date && c.days.length === 7 && family.children().some((k) => k.id === c.childId));
  return [
    // On Sunday there might be no more planned dinners this week. Simulate a conflict without filling a slot.
    { id: id(), kind: 'meal', title: 'Baked ziti', date: taken?.date ?? addDays(date, 1), slot: 'dinner', added: false, ...(!taken && { problem: 'slot_taken' }) },
    ...(chore ? [
      { id: id(), kind: 'chore' as const, childId: chore.childId, points: chore.points, title: chore.title, date, added: false },
      { id: id(), kind: 'chore' as const, childId: chore.childId, points: 3, title: 'Fill the water bowl', date, added: false },
    ] : []),
    { id: id(), kind: 'meal', title: 'Tap Add all to keep your account', date, slot: 'lunch', added: false },
    { id: id(), kind: 'meal', title: 'Garden vegetable soup', date, slot: 'dinner', added: false },
  ];
}

export function registerClaude(family: Home) {
  const changes = new EventTarget();
  let yours: Claude['yours'];
  const others = new Set<string>();
  let since: string | undefined;
  let lastAsked: Claude['lastAsked'];
  let proposals: Proposal[] = [];
  const state = (): Claude => {
    const waitsFor = family.parents().filter((p) => p.you ? yours !== 'yes' : !others.has(p.id)).map((p) => p.name);
    if (waitsFor.length) since = undefined;
    else since ??= new Date().toISOString();
    return {
      available: true, terms: TERMS, on: !waitsFor.length, waitsFor,
      ...(yours && { yours }), ...(since && { since }), ...(lastAsked && { lastAsked }),
    };
  };
  const waiting = () => {
    proposals = proposals.filter((p) => Date.parse(p.until) > Date.now() && p.entries.some((e) => !e.added));
    return state().on ? proposals : [];
  };

  on('get', '/claude', () => ok(state()));
  on('put', '/claude/answer', ({ body }) => {
    if (body.yes && body.terms !== TERMS) return refuse(409, 'other_terms', 'The terms changed.');
    yours = body.yes ? 'yes' : 'no';
    if (!body.yes) proposals = [];
    else setTimeout(() => {
      if (yours !== 'yes') return;
      for (const parent of family.parents()) if (!parent.you) others.add(parent.id);
      changes.dispatchEvent(new Event('change'));
    }, 1800);
    return ok(state());
  });
  on('get', '/claude/proposals', () => ok({
    proposals: waiting().map((p) => ({
      ...p, entries: p.entries.map((item) => {
        const reason = !item.added && problem(family, item);
        return reason ? { ...item, problem: reason } : item;
      }),
    })),
  }));
  on('delete', '/claude/proposals/{proposalId}', ({ path }) => {
    const proposal = must(waiting().find((p) => p.id === path.proposalId));
    proposals = proposals.filter((p) => p !== proposal);
    return gone();
  });
  on('post', '/claude/proposals/{proposalId}/entries/{entryId}/add', ({ path }) => {
    const proposal = must(waiting().find((p) => p.id === path.proposalId));
    const item = must(proposal.entries.find((e) => e.id === path.entryId));
    if (item.added) return refuse(409, 'already_added', 'Already added.');
    const reason = problem(family, item);
    if (reason) return refuse(409, reason, 'The plan changed.');
    const base = { id: id(), title: item.title, version: 1 };
    if (item.kind === 'meal') family.mealsFor(must(item.date)).push({ ...base, slot: must(item.slot) });
    else family.addChore({ ...base, childId: must(item.childId), points: must(item.points), days: item.days ?? [], ...(item.date && { date: item.date }) });
    item.added = true;
    return gone();
  });

  return {
    state,
    subscribe: (changed: () => void) => {
      changes.addEventListener('change', changed);
      return () => { changes.removeEventListener('change', changed); };
    },
    propose(example: Example) {
      if (!state().on) return 'Every parent has to agree first.';
      if (waiting().length >= 5) return 'Five suggestions are waiting. Put one away in the Inbox first.';
      const entries = example === 'dinners' ? nextDinners(family, family.mealWeek(today()).weekStart)
        : example === 'chores' ? saturdayChores(family.children(), new Date()) : trouble(family);
      if (!entries.length) return example === 'dinners' ? 'Every dinner next week is planned.' : 'There are no children on the list.';
      const last = entries.map((e) => must(e.date)).sort().at(-1);
      const end = new Date(`${addDays(must(last), 1)}T00:00`).getTime();
      const until = new Date(Math.min(Date.now() + week, end)).toISOString();
      lastAsked = { at: new Date().toISOString(), name: must(family.parents().find((p) => p.you)).name };
      proposals.push({ ...lastAsked, id: id(), entries, until });
      changes.dispatchEvent(new Event('change'));
      return undefined;
    },
  };
}
