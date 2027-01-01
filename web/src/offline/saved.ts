// What the wall and a child's page keep in the browser, so they work while OpenCozy can't be
// reached: its last answers, and the ticks still to send. One record, and it belongs to one pairing.
import type { QueryClient, QueryKey } from '@tanstack/react-query';

import type { Child, Household } from '../api/client';
import type { components } from '../api/schema.gen';

export type DisplaySession = components['schemas']['DisplaySession'];
export type Place = 'display' | 'kid';

/** Who this browser belongs to: a household, and on a child's device that child. */
export interface Who {
  household: Pick<Household, 'id' | 'name' | 'timeZone'>;
  child?: Child;
}

/** A tick not counted yet. */
export interface Tick {
  /** Its Idempotency-Key, made once when it was tapped. */
  key: string;
  /** The household's day it was tapped for. */
  day: string;
  /** The chore, or the step of `routineId`. */
  itemId: string;
  routineId?: string;
  title: string;
  childName: string;
  /** The child it was shown for. Missing in ticks saved before it was kept. */
  childId?: string;
  /** Why the server will never count it, in words to show. It isn't sent again. */
  refused?: string;
}

export interface Saved {
  pairing: string;
  /** When OpenCozy last answered (this device's clock). */
  reachedAt: number;
  ticks: Tick[];
  /** Missing after a child's session ended: only the ticks wait for the next one. */
  day?: { who: Who; answers: { key: QueryKey; data: unknown; at: number }[] };
}

export const pairingOf = (who: Who) => [who.household.id, who.child?.id].filter(Boolean).join('/');

// The number goes up when the format changes: an older record is then left out, never misread.
// The click-through gives each of its screens a record of its own.
export const storage = { name: (place: Place) => `opencozy:saved:1:${place}` };

// Keep the family's pages, never a reference to a local card, personal
// content, tiles or permission to contact a house. Also scrub older saves.
function familyOnly(saved: Saved | undefined) {
  if (!saved?.day) return saved;
  const answers = saved.day.answers.filter(({ key }) => key[0] === 'display' && ['today', 'session', 'tvs', 'calendar', 'meals', 'rewards'].includes(String(key[1])))
    .map(answer => {
      if (answer.key[1] !== 'session') return answer;
      const { household, scopes, pages } = answer.data as DisplaySession;
      const session: DisplaySession = {
        household, scopes: scopes.filter(scope => scope !== 'home'),
        ...(pages && { pages: pages.map(({ id, name, cards }) => ({
          id, name, cards: cards.flatMap(({ kind, size, childId }) =>
            kind === 'today' || kind === 'tvs' || kind === 'calendar' || kind === 'meals'
              ? [{ kind, size, ...(childId && { childId }) }] : []),
        })).filter(page => page.cards.length) }),
      };
      return { ...answer, data: session };
    });
  return { ...saved, day: { ...saved.day, answers } };
}

export function read(name: string): Saved | undefined {
  try {
    return familyOnly((JSON.parse(localStorage.getItem(name) ?? 'null') as Saved | null) ?? undefined);
  } catch {
    return undefined;
  }
}

// Storage can be missing or throw (blocked, full); then what is saved lasts as long as the page.
export function write(name: string, next: Saved | undefined) {
  const saved = familyOnly(next);
  try {
    if (saved) localStorage.setItem(name, JSON.stringify(saved));
    else localStorage.removeItem(name);
  } catch {
    // memory only
  }
  return saved;
}

declare module '@tanstack/react-query' {
  interface Register {
    queryMeta: { saved?: boolean };
  }
}

/** Spread into a query whose answer the wall or a child's page shows while offline. Its key must not change. */
export const keep = { meta: { saved: true }, gcTime: Infinity } as const;

export const answersOf = (queryClient: QueryClient) =>
  queryClient
    .getQueryCache()
    .findAll({ predicate: (q) => q.meta?.saved === true && q.state.data !== undefined })
    .map((q) => ({ key: q.queryKey, data: q.state.data, at: q.state.dataUpdatedAt }));

export function restore(queryClient: QueryClient, saved: Saved | undefined) {
  for (const { key, data, at } of saved?.day?.answers ?? []) {
    queryClient.setQueryDefaults(key, keep);
    queryClient.setQueryData(key, data, { updatedAt: at });
  }
}
