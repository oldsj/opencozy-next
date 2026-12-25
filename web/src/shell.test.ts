import { describe, expect, it } from 'vitest';

import { manageGroups } from './shell';

const current = (path: string) =>
  manageGroups(path, undefined)
    .flatMap((g) => g.items)
    .filter((i) => i.current)
    .map((i) => i.label);

describe('manageGroups', () => {
  it('marks the section a page belongs to', () => {
    expect(current('/')).toEqual(['Overview']);
    expect(current('/chores')).toEqual(['Chores']);
    expect(current('/children/0190a000-0000-7000-8000-0000000000c1/points')).toEqual(['Children']);
    expect(current('/redemptions')).toEqual(['Rewards']);
    expect(current('/calendars')).toEqual(['Calendar']);
    expect(current('/calendar/events/abc')).toEqual(['Calendar']);
    expect(current('/recipes/new')).toEqual(['Recipes']);
    expect(current('/login')).toEqual([]);
  });

  it('counts the inbox, and shows no badge when nothing waits', () => {
    const inbox = (n: number) => manageGroups('/', n)[0]?.items.find((i) => i.href === '/inbox');
    expect(inbox(3)?.badge).toBe(3);
    expect(inbox(0)?.badge).toBeUndefined();
  });
});
