import { Notice } from '@app/design';

import type { Device } from '../api/client';
import { useFamilyTime } from '../offline/clock';
import { lateWords, lockWords } from './device-lock';

/** What a parent should know about the lock of this device. Nothing while it is as it should be. */
export function LockNotice({ device }: { device: Device }) {
  const time = useFamilyTime({ day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
  if (!device.lock) return null;
  const { text, withoutTime } = lockWords(device.lock, time);
  const news = [text, lateWords(device.lock, time)].filter(Boolean);
  if (news.length === 0) return null;
  return <Notice tone={withoutTime || device.lock.late ? 'attention' : 'info'}>{`${device.name}: ${news.join(' ')}`}</Notice>;
}
