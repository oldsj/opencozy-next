import type { TagTone } from '@app/design';

import { APP_NAME } from '../app-name';
import type { components } from '../api/schema.gen';

export type DeviceLock = components['schemas']['DeviceLock'];

export interface LockWords {
  tag: string;
  tone: TagTone;
  /** What a parent should know or do about it, if anything. */
  text: string | null;
  /** The apps are open, and the child has no time for it. */
  withoutTime: boolean;
}

/** What a child's device says about its lock, in a parent's words. `time` writes a moment for this family. */
export function lockWords(lock: DeviceLock, time: (at: string) => string): LockWords {
  const until = lock.until ? time(lock.until) : '';
  switch (lock.state) {
    case 'locked':
      return { tag: 'Locked', tone: 'neutral', text: null, withoutTime: false };
    case 'open':
      return { tag: 'Open', tone: 'positive', text: null, withoutTime: false };
    case 'open_by_parent':
      return { tag: 'Opened with the PIN', tone: 'attention', text: `Somebody opened it on the device with the parent PIN, until ${until}. If that wasn’t a parent, change the PIN there.`, withoutTime: true };
    case 'open_without_time':
      return { tag: 'Open without time', tone: 'attention', text: `It is open until ${until}, longer than there is time. Open ${APP_NAME} on it once to put that right.`, withoutTime: true };
    case 'unheard':
      return { tag: 'Not heard from', tone: 'neutral', text: `Its time was over at ${until}. It locks by itself then, but hasn’t said so yet.`, withoutTime: false };
    case 'no_permission':
      return { tag: 'Not locked', tone: 'attention', text: `Nothing is locked since ${time(lock.since)}, because the Screen Time permission is missing. Open ${APP_NAME} on it and tap “Ask a parent to approve”. Then choose the apps again.`, withoutTime: true };
    case 'needs_apps':
      return { tag: 'Not locked', tone: 'attention', text: `It may lock nothing, because the apps have to be chosen on it again. Open ${APP_NAME} on it, then the parent page, and “Choose apps to lock”.`, withoutTime: true };
  }
}

/** That it locked too late in the last days, if it did. */
export function lateWords(lock: DeviceLock, time: (at: string) => string): string | null {
  return lock.late ? `It was open too long: its time was over at ${time(lock.late.overAt)}, and it locked at ${time(lock.late.lockedAt)}.` : null;
}
