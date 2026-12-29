import { expect, it } from 'vitest';
import type { Device } from './client';
import { doorStatus, entrances } from './doors';

const sensor: Device = { name: 'shell-door', label: 'Deck door', kind: 'door', room: 'Deck', state: 'closed' };
const lock: Device = { name: 'tide-bolt', kind: 'lock', room: 'Deck', state: 'unlocked' };

function read(change: Partial<Device>, contact = 'closed', pad = true) {
  return doorStatus({ id: 'deck', title: 'Deck door', sensor: { ...sensor, state: contact }, lock: { ...lock, ...change } }, pad);
}

it('says why the lock needs a look and still offers another try', () => {
  expect(read({ alert: 'jammed' })).toMatchObject({ text: 'Jammed', action: 'Lock' });
  expect(read({ state: 'jammed' })).toMatchObject({ text: 'Jammed', action: 'Lock' });
  expect(read({ alert: 'not_locking' })).toMatchObject({ text: 'Needs a look', reason: 'Locking failed.', action: 'Lock' });
  expect(read({ needs_a_look: ['not_locked_for_too_long'] })).toMatchObject({ reason: 'Unlocked too long.', action: 'Lock' });
  expect(read({ needs_a_look: ['lock_failed', 'not_locked_for_too_long'] })).toMatchObject({
    text: 'Needs a look', reason: 'Locking failed. Unlocked too long.', action: 'Lock',
  });
});

it('uses the confirmed lock state and the pad for unlocking, even with a warning', () => {
  expect(read({ state: 'locked' })).toMatchObject({ text: 'Locked and closed', action: 'Unlock' });
  expect(read({ state: 'locked', needs_a_look: ['lock_failed'] })).toMatchObject({
    text: 'Needs a look', reason: 'Locked and closed now. An earlier try failed.', action: 'Unlock',
  });
  expect(read({ state: 'locked', bolt: 'may_not_hold_door' })).toMatchObject({
    text: 'Unlocked', reason: 'Unlock once, then lock again.', action: 'Unlock',
  });
  expect(read({ state: 'unlocked', bolt: 'may_not_hold_door' })).toMatchObject({ text: 'Unlocked', action: 'Unlock' });
  expect(read({ state: 'unlocked', bolt: 'may_not_hold_door' }, 'closed', false).action).toBeNull();
  expect(read({ state: 'locked' }, 'closed', false).action).toBeNull();
  expect(read({}, 'closed', false)).toMatchObject({ text: 'Unlocked', action: 'Lock' });
});

it('requires a closed door and a known lock before showing a button', () => {
  expect(read({ state: 'locked' }, 'open')).toMatchObject({ text: 'Open', action: null });
  expect(read({}, 'unknown')).toMatchObject({ text: 'Not known', action: null });
  expect(read({ state: 'unknown' })).toMatchObject({ text: 'Not known', action: null });
});

it('matches each lock to the sensor in its room and keeps other doors visible', () => {
  const doors = entrances([lock, { ...sensor, name: 'side', label: 'Side door', room: 'Den' },
    { ...sensor, name: 'front', label: 'Front door', room: 'Hall', state: 'open' },
    { ...lock, name: 'latch', room: 'Hall' }, sensor]);
  expect(doors.map(entry => [entry.title, doorStatus(entry).text, doorStatus(entry).action])).toEqual([
    ['Deck door', 'Unlocked', 'Lock'], ['Front door', 'Open', null], ['Side door', 'Closed', null],
  ]);
});

it('never treats an ambiguous sensor as proof that a lock holds a closed door', () => {
  const unknown = { text: 'Not known', action: null };
  const closed = { text: 'Closed', action: null };
  expect(entrances([sensor, lock, { ...lock, name: 'spare', state: 'locked' }])
    .map(entry => doorStatus(entry, true))).toMatchObject([unknown, unknown, closed]);
  expect(entrances([sensor, { ...sensor, name: 'side' }, lock])
    .map(entry => doorStatus(entry, true))).toMatchObject([unknown, closed, closed]);
});
