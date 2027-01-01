// Pretend answers come from the same family as Meals, Chores and the wall. No service or key.
import type { components } from '../src/api/schema.gen';
import { addDays, dayLabel } from '../src/routes/calendar';
import { addressProblem, retentionWarning, TERMS } from '../src/routes/help/terms';
import { gone, must, ok, on, refuse } from './api';

type S = components['schemas'];
type Question = S['HelpQuestion'];
export type Family = {
  parents: () => S['Adult'][];
  children: () => S['Child'][];
  balance: (child: string) => number;
  events: S['CalendarEventDetail'][];
  mealWeek: (week: string | undefined) => S['MealWeek'];
  mealsFor: (date: string) => S['Meal'][];
  addChore: (chore: S['Chore']) => void;
};

const id = () => crypto.randomUUID();
const dateOf = (date: Date) => date.toLocaleDateString('en-CA');
const dinner = (date: string, title: string): S['HelpSuggestion'] => ({ id: id(), kind: 'meal', date, slot: 'dinner', title, added: false });

export function saturdayChores(kids: S['Child'][], now: Date) {
  const date = addDays(dateOf(now), 6 - now.getDay());
  const tasks = ['Fold the towels', 'Sweep the porch', 'Match the socks'];
  return kids.slice(0, tasks.length).map((kid, i): S['HelpSuggestion'] => ({
    id: id(), kind: 'chore', childId: kid.id, date, points: 5 - i, title: must(tasks[i]), added: false,
  }));
}

export function nextDinners(family: Family, start: string) {
  const titles = ['Lemon chicken and rice', 'Black bean tacos', 'Pasta with peas', 'Tomato soup and toast', 'Make-your-own pizzas', 'Baked potatoes and broccoli', 'Pancakes with berries'];
  return family.mealWeek(addDays(start, 7)).days.flatMap(({ date, meals }, i) =>
    meals.some((m) => m.slot === 'dinner') ? [] : [dinner(date, must(titles[i]))]);
}

function reply(family: Family, text: string): Pick<Question, 'answer' | 'state' | 'lookedAt' | 'suggestions' | 'problem'> {
  const answered = (answer: string, lookedAt: Question['lookedAt'], suggestions: Question['suggestions'] = []) =>
    ({ state: 'answered' as const, answer, lookedAt, suggestions });
  const now = new Date();
  const today = dateOf(now);
  const kids = family.children();
  const week = family.mealWeek(today);
  if (/try a problem/i.test(text)) return { state: 'failed', problem: 'bad_key', lookedAt: [], suggestions: [] };
  if (/point/i.test(text)) {
    return answered(kids.map((k) => `${k.name} has ${String(family.balance(k.id))} points.`).join('\n') || 'There are no children on the list.', ['points']);
  }
  if (/chore|saturday/i.test(text)) {
    const suggestions = saturdayChores(kids, now);
    return answered(suggestions.length ? 'Here’s one small job for each child on Saturday.' : 'There are no children on the list.', ['day'], suggestions);
  }
  if (/tonight|today.*dinner|dinner.*today/i.test(text)) {
    const meal = family.mealsFor(today).find((m) => m.slot === 'dinner');
    return meal ? answered(`You have ${meal.title} planned for tonight.`, ['meals'])
      : answered('How about a quick dinner with a pot of soup and warm sandwiches?', ['meals'], [dinner(today, 'Tomato soup and grilled cheese')]);
  }
  if (/next week|dinners|plan.*meal/i.test(text)) {
    const suggestions = nextDinners(family, week.weekStart);
    return answered(suggestions.length ? 'Here’s a dinner for each open night next week. I’ve kept the weeknights simple.' : 'You already have dinner planned for every night next week.', ['meals'], suggestions);
  }
  if (/tomorrow|this week|calendar/i.test(text)) {
    const dates = /tomorrow/i.test(text) ? [addDays(today, 1)] : week.days.map((d) => d.date);
    const lines = dates.flatMap((date) => {
      const events = family.events.filter((event) => dateOf(new Date(event.start)) === date).map((event) => {
        const names = kids.filter((k) => event.children.includes(k.id)).map((k) => k.name);
        return `${event.title ?? 'An event'}${names.length ? ` for ${names.join(' and ')}` : ''} at ${new Date(event.start).toLocaleTimeString('en-US', { timeStyle: 'short' })}.`;
      });
      const meal = family.mealsFor(date).find((m) => m.slot === 'dinner');
      if (meal) events.push(`${meal.title} for dinner.`);
      return events.length ? [`${dayLabel(date, { weekday: 'long' })} — ${events.join(' ')}`] : [];
    });
    return answered(lines.join('\n\n') || 'Nothing on the calendar or meal plan yet.', ['calendar', 'meals']);
  }
  return answered('I can’t answer that one. Try asking what’s on this week or what to make for dinner tonight.', []);
}

export function registerHelp(family: Family) {
  let setup: S['HelpSetupShown'] | undefined = { service: 'anthropic', model: 'claude-opus-5-6', pays: 'own', keyEnding: 'ab12', questionsAMonth: 300, version: 1 };
  let address: string | undefined;
  let questions: Question[] = [];
  let used = 0;
  let yours: S['Help']['yours'];
  const others = new Set<string>();
  const state = (): S['Help'] => {
    const waitsFor = family.parents().filter((p) => p.you ? yours !== 'yes' : !others.has(p.id)).map((p) => p.name);
    return {
      available: true, included: true, on: !!setup && !waitsFor.length, terms: TERMS, waitsFor,
      ...(setup && { setup }), ...(yours && { yours }), usedThisMonth: used,
      ...(setup?.service === 'anthropic' && { centsThisMonth: used * 2 }),
    };
  };
  const reset = () => { yours = undefined; others.clear(); questions = []; };

  on('get', '/help', () => ok(state()));
  on('put', '/help/setup', ({ body }) => {
    if (body.service === 'openai' && !body.zeroRetention) return refuse(422, 'zero_retention_needed', retentionWarning);
    if ((setup?.version ?? 0) !== body.expectedVersion) return refuse(409, 'version_conflict', 'The setup changed.');
    const url = body.address && URL.parse(body.address);
    const problem = body.service === 'compatible' && addressProblem(body.address ?? '');
    if (problem) return refuse(422, 'service_unreachable', problem);
    if (body.pays === 'included' && body.questionsAMonth > 200) return refuse(400, 'invalid_request', 'At most 200 questions a month are included.');
    if (setup?.service !== body.service || address !== body.address || setup.pays !== body.pays) reset();
    address = body.address;
    setup = {
      model: body.model, service: body.service, pays: body.pays, questionsAMonth: body.questionsAMonth, version: body.expectedVersion + 1,
      ...(url && { host: url.host }), ...(body.pays === 'own' && { keyEnding: 'ab12' }),
    };
    return ok(state());
  });
  on('delete', '/help/setup', () => { setup = undefined; address = undefined; reset(); return gone(); });
  on('put', '/help/answer', ({ body }) => {
    if (!setup) return refuse(422, 'not_set_up', 'Choose a service first.');
    if (body.yes && (body.service !== setup.service || body.terms !== TERMS || body.version !== setup.version)) return refuse(409, 'other_terms', 'The service changed.');
    yours = body.yes ? 'yes' : 'no';
    if (!body.yes) questions = [];
    else {
      const current = setup;
      setTimeout(() => {
        if (current === setup && yours === 'yes') for (const p of family.parents()) if (!p.you) others.add(p.id);
      }, 1800);
    }
    return ok(state());
  });
  on('get', '/help/questions', () => {
    questions = questions.filter((q) => Date.now() - Date.parse(q.at) < 86_400_000);
    return ok({ questions });
  });
  on('delete', '/help/questions', () => { questions = []; return gone(); });
  on('post', '/help/questions', async ({ body }) => {
    if (!setup) return refuse(422, 'not_set_up', 'Choose a service first.');
    if (!state().on) return refuse(422, 'not_on', 'AI help is off.');
    if (questions.some((q) => q.state === 'asked')) return refuse(422, 'one_at_a_time', 'One question at a time.');
    if (used >= setup.questionsAMonth) return refuse(422, 'enough_this_month', 'At the monthly limit.');
    used++;
    const q: Question = { id: id(), at: new Date().toISOString(), text: body.text, service: setup.service, state: 'asked', lookedAt: [], suggestions: [] };
    questions.push(q);
    await new Promise((resolve) => setTimeout(resolve, 2200));
    if (!questions.includes(q)) return refuse(422, 'not_on', 'This question is gone.');
    Object.assign(q, reply(family, body.text));
    return ok(q);
  });
  on('post', '/help/questions/{questionId}/suggestions/{suggestionId}/add', ({ path }) => {
    if (!state().on) return refuse(422, 'not_on', 'AI help is off.');
    const q = must(questions.find((row) => row.id === path.questionId));
    const item = must(q.suggestions.find((s) => s.id === path.suggestionId));
    if (item.added) return refuse(409, 'already_added', 'Already added.');
    if (item.kind === 'meal') {
      const meals = family.mealsFor(must(item.date));
      if (meals.some((m) => m.slot === item.slot)) return refuse(409, 'slot_taken', 'Already planned.');
      meals.push({ id: id(), slot: must(item.slot), title: item.title, version: 1 });
    } else {
      const child = must(family.children().find((k) => k.id === item.childId));
      family.addChore({ id: id(), childId: child.id, title: item.title, points: must(item.points), date: must(item.date), days: [], version: 1 });
    }
    item.added = true;
    return ok(q);
  });
}
