import { expect, it } from 'vitest';
import type { Device } from './client';
import { doorActions, doorStatus, entrances } from './doors';

const sensor: Device = { name: 'shell-door', label: 'Deck door', kind: 'door', room: 'Deck', state: 'closed' };
const lock: Device = { name: 'tide-bolt', kind: 'lock', room: 'Deck', state: 'unlocked', door: 'shell-door' };

function read(change: Partial<Device>, contact = 'closed', pad = true) {
  const door = { id: 'deck', title: 'Deck door', sensor: { ...sensor, state: contact }, lock: { ...lock, ...change } };
  return { ...doorStatus(door), actions: doorActions(door, pad, false) };
}

it('says why the lock needs a look and still offers another try', () => {
  expect(read({ alert: 'jammed' })).toMatchObject({ text: 'Jammed', actions: ['Lock'] });
  expect(read({ state: 'jammed' })).toMatchObject({ text: 'Jammed', actions: ['Lock'] });
  expect(read({ alert: 'not_locking' })).toMatchObject({ text: 'Needs a look', reason: 'Locking failed.', actions: ['Lock'] });
  expect(read({ needs_a_look: ['not_locked_for_too_long'] })).toMatchObject({ reason: 'Unlocked too long.', actions: ['Lock'] });
  expect(read({ needs_a_look: ['lock_failed', 'not_locked_for_too_long'] })).toMatchObject({
    text: 'Needs a look', reason: 'Locking failed. Unlocked too long.', actions: ['Lock'],
  });
});

it('uses the confirmed lock state and the pad for unlocking, even with a warning', () => {
  expect(read({ state: 'locked' })).toMatchObject({ text: 'Locked and closed', actions: ['Unlock'] });
  expect(read({ state: 'locked', needs_a_look: ['lock_failed'] })).toMatchObject({
    text: 'Needs a look', reason: 'Locked and closed now. An earlier try failed.', actions: ['Unlock'],
  });
  expect(read({ state: 'locked', bolt: 'may_not_hold_door' })).toMatchObject({
    text: 'Unlocked', reason: 'Unlock once, then lock again.', actions: ['Unlock'],
  });
  expect(read({ state: 'unlocked', bolt: 'may_not_hold_door' })).toMatchObject({ text: 'Unlocked', actions: ['Unlock'] });
  expect(read({ state: 'unlocked', bolt: 'may_not_hold_door' }, 'closed', false).actions).toEqual([]);
  expect(read({ state: 'locked' }, 'closed', false).actions).toEqual([]);
  expect(read({}, 'closed', false)).toMatchObject({ text: 'Unlocked', actions: ['Lock'] });
});

it('requires a closed door and hides controls during a brief unknown reading', () => {
  expect(read({ state: 'locked' }, 'open')).toMatchObject({ text: 'Open', actions: [] });
  expect(read({}, 'unknown')).toMatchObject({ text: 'Not known', actions: [] });
  expect(read({ state: 'unknown' })).toMatchObject({ text: 'Not known', actions: [] });
});

it('matches a lock to the sensor the house names, whatever the rooms say', () => {
  const doors = entrances([lock, { ...sensor, name: 'side', label: 'Side door' },
    { ...sensor, name: 'front', label: 'Front door', room: 'Hall', state: 'open' },
    { ...lock, name: 'latch', door: 'front' }, sensor]);
  expect(doors.map(entry => [entry.title, doorStatus(entry).text, doorActions(entry, false, false)])).toEqual([
    ['Deck door', 'Unlocked', ['Lock']], ['Front door', 'Open', []], ['Side door', 'Closed', []],
  ]);
});

it('knows nothing of a door, and offers no button, unless one lock names one sensor that is there', () => {
  const read = (...devices: Device[]) => entrances(devices).map(entry => [doorStatus(entry).text, doorActions(entry, true, true)]);
  const { door, ...unnamed } = lock;
  expect(door).toBe(sensor.name);
  expect(read(unnamed, sensor)).toEqual([['Not known', []], ['Closed', []]]);
  expect(read(lock, { ...sensor, name: 'side' })).toEqual([['Not known', []], ['Closed', []]]);
  expect(read(lock, { ...sensor, kind: 'leak' })).toEqual([['Not known', []]]);
  expect(read(sensor, lock, { ...lock, name: 'spare', state: 'locked' })).toEqual([['Not known', []], ['Not known', []], ['Closed', []]]);
});
