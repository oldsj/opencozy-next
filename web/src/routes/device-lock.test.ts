import { describe, expect, it } from 'vitest';

import { lateWords, lockWords, type DeviceLock } from './device-lock';

const time = (at: string) => at.slice(11, 16);
const lock = (state: DeviceLock['state']): DeviceLock => ({ state, since: '2026-12-28T16:00:00Z', until: '2026-12-28T17:30:00Z' });

describe('what a parent sees of the lock', () => {
  it('says when the apps are open without time, and only then', () => {
    const without = (['locked', 'open', 'open_by_parent', 'open_without_time', 'unheard', 'no_permission', 'needs_apps'] as const).filter((state) => lockWords(lock(state), time).withoutTime);
    expect(without).toEqual(['open_by_parent', 'open_without_time', 'no_permission', 'needs_apps']);
  });

  it('says how long it was open too long', () => {
    expect(lateWords(lock('locked'), time)).toBeNull();
    expect(lateWords({ ...lock('locked'), late: { overAt: '2026-12-28T16:30:00Z', lockedAt: '2026-12-28T17:10:00Z' } }, time)).toContain('over at 16:30, and it locked at 17:10');
  });
});
