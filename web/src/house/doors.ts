import { label, type Device } from './client';
import type { Order } from './access';

export interface Entrance {
  id: string;
  title: string;
  lock: Device | undefined;
  sensor: Device | undefined;
}

// Only the house says which sensor is on a lock's door, never the room: two
// doors can be in one. A lock without a sensor of its own isn't known.
export function entrances(devices: Device[]): Entrance[] {
  const locks = devices.filter(d => d.kind === 'lock');
  const sensors = devices.filter(d => d.kind === 'door');
  const paired = new Set<Device>();
  const cards: Entrance[] = [];
  for (const lock of locks) {
    const shared = locks.some(other => other !== lock && other.door === lock.door);
    const sensor = lock.door && !shared ? sensors.find(d => d.name === lock.door) : undefined;
    if (sensor) paired.add(sensor);
    cards.push({ id: 'door-' + lock.name, title: label(sensor ?? lock), lock, sensor });
  }
  for (const sensor of sensors) {
    if (!paired.has(sensor)) cards.push({ id: 'door-' + sensor.name, title: label(sensor), lock: undefined, sensor });
  }
  return cards;
}

function status({ sensor, lock }: Entrance) {
  const unknown = { text: 'Not known', tone: 'unknown' } as const;
  if (!sensor) return unknown;
  if (lock?.state === 'jammed' || lock?.alert === 'jammed' || sensor.alert === 'jammed') {
    return { text: 'Jammed', tone: 'danger' } as const;
  }
  if (sensor.state === 'open') return { text: 'Open', tone: 'info' } as const;
  if (sensor.state !== 'closed') return unknown;
  if (!lock) return { text: 'Closed', tone: 'closed' } as const;
  if (lock.bolt === 'may_not_hold_door') {
    return { text: 'Unlocked', tone: 'attention', reason: 'Unlock once, then lock again.' } as const;
  }
  const reasons = [...(lock.needs_a_look ?? []), ...(sensor.needs_a_look ?? [])];
  const failed = lock.alert === 'not_locking' || sensor.alert === 'not_locking' || reasons.includes('lock_failed');
  const long = reasons.includes('not_locked_for_too_long');
  if (failed || long) {
    // The house keeps the warning while it waits for a steady lock reading.
    const why = lock.state === 'locked'
      ? ['Locked and closed now.', failed && 'An earlier try failed.', long && 'It was unlocked too long.']
      : [failed && 'Locking failed.', long && 'Unlocked too long.'];
    return { text: 'Needs a look', tone: 'look', reason: why.filter(Boolean).join(' ') } as const;
  }
  if (lock.state === 'locked') return { text: 'Locked and closed', tone: 'positive' } as const;
  if (lock.state === 'unlocked') return { text: 'Unlocked', tone: 'attention' } as const;
  return unknown;
}

export function doorActions({ sensor, lock }: Entrance, padAvailable: boolean, unknownLongEnough: boolean, order?: Order) {
  const actions: ('Lock' | 'Unlock')[] = [];
  if (sensor?.state !== 'closed' || !lock) return actions;
  const unknown = lock.state === 'unknown' && unknownLongEnough;
  if (order?.pending && !(unknown && order.retry)) return actions;
  // An extended bolt that may miss the frame is reported as "unlocked".
  // The house requires the bolt to retract before it can lock again.
  const extended = lock.state === 'locked' || (lock.state === 'unlocked' && lock.bolt === 'may_not_hold_door');
  if (unknown || (!extended && (lock.state === 'unlocked' || lock.state === 'jammed'))) actions.push('Lock');
  if (padAvailable && (unknown || extended)) actions.push('Unlock');
  return actions;
}

export function doorStatus(entrance: Entrance) {
  const sign = status(entrance);
  return { ...sign, reason: 'reason' in sign ? sign.reason : undefined };
}
