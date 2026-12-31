import { expect, it } from 'vitest';
import { accessStatus } from './access';
import { browserPad, type Device } from './client';

const garage: Device = { kind: 'garage', name: 'pelican-garage', state: 'closed' };
const alarm: Device = { kind: 'alarm', name: 'foghorn-alarm', state: 'off' };

it('only offers opening, and never while the garage is open or moving', () => {
  for (const state of ['closed', 'unknown', 'open', 'moving']) {
    const { actions } = accessStatus({ ...garage, state }, true);
    expect(actions).toEqual(state === 'open' || state === 'moving' ? [] : ['openGarage']);
  }
});

it('keeps unrecognized reports unknown and allows a parent to stop a ringing alarm', () => {
  for (const state of ['unknown', 'off', { on: false }]) {
    expect(accessStatus({ ...garage, state }, true).reading).toBe('unknown');
  }
  for (const state of ['unknown', 'closed', { on: false }]) {
    expect(accessStatus({ ...alarm, state }, true)).toEqual({ reading: 'unknown', actions: ['alarmOn', 'alarmOff'] });
  }
  expect(accessStatus({ ...alarm, state: 'ringing' }, true).actions).toEqual(['alarmOff']);
});

it('offers neither control in a browser, even with a missing reading', () => {
  for (const device of [garage, alarm]) {
    for (const state of ['closed', 'open', 'moving', 'off', 'on', 'ringing', 'unknown']) {
      expect(accessStatus({ ...device, state }, browserPad.available).actions).toEqual([]);
    }
  }
});
