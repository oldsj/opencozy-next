import { afterEach, expect, it, vi } from 'vitest';
import { browserPad, createHouse, type Device, type DoorPad, type Snapshot } from './client';
import { doorStatus, entrances } from './doors';

const mark = { 'X-OpenCozy-House': '1' };
const all: Snapshot = {
  house: 'connected', since: null, rooms: ['Deck'],
  devices: [{ name: 'gull-fan', kind: 'fan', room: 'Deck', state: { on: false } }],
  cameras: [{ name: 'pond', label: 'Pond', moved_at: '2026-12-29T21:16:00Z', needs_pin: false }],
  catalog: [],
};

async function open(devices = all.devices, sent = vi.fn<(path: string, init: RequestInit) => Promise<Response> | undefined>()) {
  vi.useFakeTimers();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      write = line => { controller.enqueue(new TextEncoder().encode(line)); };
    },
  });
  const house = createHouse((path, init) => {
    if (path === '/house/changes') return Promise.resolve(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }));
    const answer = sent(path, init);
    if (answer) return answer;
    if (!path.startsWith('/house/cameras/')) expect(init.method).toBe('PATCH');
    return Promise.resolve(Response.json({ error: { code: 'device_failed', message: 'The fan didn’t start.' } }, { status: 502, headers: mark }));
  });
  stop = house.start();
  write('event: all\r\ndata: ' + JSON.stringify({ ...all, devices }) + '\r\n\r\n');
  await vi.advanceTimersByTimeAsync(1);
  expect(house.read().house).toBe('connected');
  return house;
}

let write: (line: string) => void;
let stop: () => void;
afterEach(() => {
  stop();
  vi.useRealTimers();
});

it('counts comment lines and forgets every reading after 40 quiet seconds', async () => {
  const house = await open();
  await vi.advanceTimersByTimeAsync(15_000);
  write(': still here\n\n');
  await vi.advanceTimersByTimeAsync(39_999);
  expect(house.read().house).toBe('connected');
  await vi.advanceTimersByTimeAsync(1);
  expect(house.read()).toMatchObject({ house: 'silent', devices: [{ state: 'unknown' }], cameras: [{ moved_at: null }] });
  expect(house.read().since).toBeTruthy();
});

it('forgets every reading within a second of waking from a long sleep, before any other event', async () => {
  const house = await open([lock, sensor]);
  // A suspended computer stops the timers but not the clock, and an open page isn't told.
  vi.setSystemTime(Date.now() + 3_600_000);
  await vi.advanceTimersByTimeAsync(1000);
  expect(house.read()).toMatchObject({ house: 'silent', devices: [{ state: 'unknown' }, { state: 'unknown' }] });
});

it('asks for a fresh list when an order hears that the house is silent', async () => {
  vi.useFakeTimers();
  let streams = 0;
  const house = createHouse(path => {
    if (path !== '/house/changes') {
      return Promise.resolve(Response.json({ error: { code: 'house_silent', message: 'The house isn’t answering.' } }, { status: 503, headers: mark }));
    }
    streams++;
    return Promise.resolve(new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('event: all\ndata: ' + JSON.stringify(all) + '\n\n')); },
    }), { headers: { 'Content-Type': 'text/event-stream' } }));
  });
  stop = house.start();
  await vi.advanceTimersByTimeAsync(1);
  await house.order('gull-fan', { on: true });
  expect(house.read()).toMatchObject({ house: 'silent', devices: [{ state: 'unknown' }] });
  await vi.advanceTimersByTimeAsync(3000);
  expect(streams).toBe(2);
  expect(house.read().house).toBe('connected');
});

it('waits for all after silence, even when a device speaks first', async () => {
  const house = await open();
  write('event: house\ndata: {"house":"silent","since":"2026-12-29T21:10:00Z"}\n\n');
  write('event: house\ndata: {"house":"connected","since":null}\n\nevent: device\ndata: ' + JSON.stringify(all.devices[0]) + '\n\n');
  await vi.advanceTimersByTimeAsync(1);
  expect(house.read()).toMatchObject({ house: 'silent', since: '2026-12-29T21:10:00Z', devices: [{ state: 'unknown' }] });
});

it('never shows an order as fact, including while waiting and after a refusal', async () => {
  const house = await open();
  const order = house.order('gull-fan', { on: true });
  expect(house.read().orders['gull-fan']?.pending).toBe(true);
  expect(house.read().devices).toEqual(all.devices);
  await order;
  expect(house.read().orders['gull-fan']).toEqual({ pending: false, problem: 'The fan didn’t start.' });
  expect(house.read().devices).toEqual(all.devices);
});

it('keeps missing readings unknown even after a successful pad answer or a ringing reply', async () => {
  const house = await open();
  const devices = [
    { name: 'pelican-garage', kind: 'garage', state: 'unknown' },
    { name: 'foghorn-alarm', kind: 'alarm', state: 'unknown' },
  ];
  write('event: all\ndata: ' + JSON.stringify({ ...all, devices }) + '\n\n');
  await vi.advanceTimersByTimeAsync(1);
  const pad: DoorPad = {
    ...browserPad, available: true,
    openGarage: () => Promise.resolve('done'),
    alarmOn: () => Promise.resolve('ringing'),
    alarmOff: () => Promise.resolve('done'),
  };
  await house.askPad(pad, 'pelican-garage', 'openGarage');
  await house.askPad(pad, 'foghorn-alarm', 'alarmOn');
  expect(house.read().devices).toEqual(devices);
  await house.askPad(pad, 'foghorn-alarm', 'alarmOff');
  expect(house.read().devices).toEqual(devices);
});

const garage = { name: 'pelican-garage', kind: 'garage', state: 'closed' };
const alarm = { name: 'foghorn-alarm', kind: 'alarm', state: 'off' };

const lock = { name: 'barnacle-bolt', kind: 'lock', room: 'Hall', state: 'locked', door: 'driftwood-door' };
const sensor = { name: 'driftwood-door', kind: 'door', room: 'Hall', state: 'closed' };

async function report(device: Device) {
  write('event: device\ndata: ' + JSON.stringify(device) + '\n\n');
  await vi.advanceTimersByTimeAsync(1);
}

function delayed<T extends string = 'done' | 'paused' | 'device_failed'>() {
  let finish!: (result: T) => void;
  const answer = new Promise<T>(resolve => { finish = resolve; });
  return { call: vi.fn(() => answer), finish };
}

it('never sends garage or alarm orders to the agent, even with a known reading', async () => {
  const sent = vi.fn();
  const house = await open([garage, alarm], sent);
  for (const device of [garage, alarm]) {
    await house.order(device.name, { on: true });
    await house.order(device.name, 'locked');
  }
  expect(sent).not.toHaveBeenCalled();
});

it('keeps a single pad through silence, shows its failure and retires it on a new report', async () => {
  const house = await open([garage]);
  const attempt = delayed();
  const pad = { ...browserPad, available: true, openGarage: attempt.call };
  const first = house.askPad(pad, garage.name, 'openGarage');
  expect(attempt.call).toHaveBeenCalledWith(garage.name);
  void house.askPad(pad, garage.name, 'openGarage');
  write('event: house\ndata: {"house":"silent","since":null}\n\n');
  await vi.advanceTimersByTimeAsync(1);
  expect(house.read().devices[0]?.state).toBe('unknown');
  write('event: all\ndata: ' + JSON.stringify({ ...all, devices: [garage] }) + '\n\n');
  await vi.advanceTimersByTimeAsync(1);
  void house.askPad(pad, garage.name, 'openGarage');
  expect(attempt.call).toHaveBeenCalledTimes(1);
  attempt.finish('device_failed');
  await first;
  expect(house.read().orders[garage.name]?.problem).toBeTruthy();
  write('event: device\ndata: ' + JSON.stringify({ ...garage, state: 'open' }) + '\n\n');
  await vi.advanceTimersByTimeAsync(1);
  expect(house.read().orders[garage.name]?.problem).toBeFalsy();
});

it.each([
  [garage, 'openGarage'],
  [{ ...alarm, state: 'on' }, 'alarmOff'],
  [{ ...alarm, state: 'ringing' }, 'alarmOff'],
  [lock, 'unlock'],
] as const)('keeps progress and the eventual failure when %o returns to its starting state', async (device, action) => {
  const house = await open([device, sensor]);
  const attempt = delayed<'device_failed' | 'door_failed'>();
  const pad = { ...browserPad, available: true, [action]: attempt.call };
  const order = house.askPad(pad, device.name, action);
  expect(attempt.call).toHaveBeenCalledWith(device.name);
  house.padVisible(device.name);
  house.padVisible(undefined);
  await report({ ...device, state: 'unknown' });
  expect(house.read().orders[device.name]).toMatchObject({ pending: true, action });
  await report(device);
  await vi.advanceTimersByTimeAsync(20_000);
  const pending = house.read().orders[device.name];
  expect(pending).toMatchObject({ pending: true, action });
  if (device.state === 'ringing') expect(pending?.retry).toBe(true);
  attempt.finish(action === 'unlock' ? 'door_failed' : 'device_failed');
  await order;
  expect(house.read().orders[device.name]?.pending).toBe(false);
  expect(house.read().orders[device.name]?.problem).toBeTruthy();
  expect(house.read().devices[0]).toEqual(device);
});

it('checks pad availability in askPad itself, even for Turn on', async () => {
  const house = await open([garage, alarm, lock, sensor]);
  const attempt = vi.fn(() => Promise.resolve('done' as const));
  const pad = { ...browserPad, unlock: attempt, openGarage: attempt, alarmOn: attempt, alarmOff: attempt };
  await house.askPad(pad, lock.name, 'unlock');
  await house.askPad(pad, garage.name, 'openGarage');
  await house.askPad(pad, alarm.name, 'alarmOn');
  await report({ ...alarm, state: 'ringing' });
  await house.askPad(pad, alarm.name, 'alarmOff');
  expect(attempt).not.toHaveBeenCalled();
});

it('checks for a known closed door in askPad before requesting an unlock', async () => {
  const house = await open([lock, { ...sensor, state: 'unknown' }]);
  const unlock = vi.fn(() => Promise.resolve('cancelled' as const));
  const pad = { ...browserPad, available: true, unlock };
  await house.askPad(pad, lock.name, 'unlock');
  await report({ ...sensor, state: 'open' });
  await house.askPad(pad, lock.name, 'unlock');
  expect(unlock).not.toHaveBeenCalled();
  await report(sensor);
  await house.askPad(pad, lock.name, 'unlock');
  expect(unlock).toHaveBeenCalledWith(lock.name);
});

it('retires a forgotten padFor with its order, even for another attempt on the same device', async () => {
  const house = await open([garage]);
  const attempt = delayed();
  const openGarage = vi.fn<DoorPad['openGarage']>().mockImplementationOnce(attempt.call)
    .mockImplementation(() => new Promise<never>(() => {}));
  const pad = { ...browserPad, available: true, openGarage };
  const first = house.askPad(pad, garage.name, 'openGarage');
  house.padVisible(garage.name);
  expect(house.read().orders[garage.name]?.entering).toBe(true);
  attempt.finish('device_failed');
  await first;
  void house.askPad(pad, garage.name, 'openGarage');
  expect(openGarage).toHaveBeenCalledTimes(2);
  expect(house.read().orders[garage.name]?.entering).toBeFalsy();
  // A late dismissal for the old attempt must not shorten the new wait.
  house.padVisible(undefined);
  const pulse = setInterval(() => { write(': still here\n\n'); }, 15_000);
  await vi.advanceTimersByTimeAsync(45_000);
  expect(house.read().orders[garage.name]?.pending).toBe(true);
  clearInterval(pulse);
});

it('can turn off a ringing alarm while another device still reports its pad', async () => {
  const house = await open([garage, { ...alarm, state: 'ringing' }]);
  const attempt = delayed();
  const alarmOff = vi.fn(() => Promise.resolve('cancelled' as const));
  const pad = { ...browserPad, available: true, openGarage: attempt.call, alarmOff };
  void house.askPad(pad, garage.name, 'openGarage');
  house.padVisible(garage.name);
  await house.askPad(pad, alarm.name, 'alarmOff');
  expect(alarmOff).toHaveBeenCalledWith(alarm.name);
  expect(house.read().orders[garage.name]?.pending).toBe(true);
});

it('drops a late reply after a changed reading and a newer order', async () => {
  const house = await open([alarm]);
  const old = delayed();
  const newer = delayed();
  const pad = { ...browserPad, available: true, alarmOn: vi.fn(() => old.call().then(() => 'device_failed' as const)), alarmOff: newer.call };
  void house.askPad(pad, alarm.name, 'alarmOn');
  void house.askPad(pad, alarm.name, 'alarmOn');
  expect(pad.alarmOn).toHaveBeenCalledTimes(1);
  write('event: device\ndata: ' + JSON.stringify({ ...alarm, state: 'on' }) + '\n\n');
  await vi.advanceTimersByTimeAsync(1);
  const latest = house.askPad(pad, alarm.name, 'alarmOff');
  expect(newer.call).toHaveBeenCalledWith(alarm.name);
  old.finish('device_failed');
  await vi.advanceTimersByTimeAsync(1);
  expect(house.read().orders[alarm.name]).toEqual({ pending: true, action: 'alarmOff' });
  newer.finish('paused');
  await latest;
  expect(house.read().orders[alarm.name]?.problem).toBeTruthy();
  await vi.advanceTimersByTimeAsync(11_000);
  expect(house.read().orders[alarm.name]?.problem).toBeFalsy();
});

it('limits Turn on to 45 seconds and PIN requests without padFor to 180 seconds', async () => {
  const ringing = { ...alarm, name: 'bell', state: 'ringing' };
  const house = await open([garage, alarm, ringing]);
  const pending = () => new Promise<never>(() => {});
  const pad = { ...browserPad, available: true, alarmOn: pending, openGarage: pending, alarmOff: pending };
  const pulse = setInterval(() => { write(': still here\n\n'); }, 15_000);
  void house.askPad(pad, alarm.name, 'alarmOn');
  void house.askPad(pad, garage.name, 'openGarage');
  void house.askPad(pad, ringing.name, 'alarmOff');
  await vi.advanceTimersByTimeAsync(44_999);
  expect(house.read().orders[alarm.name]?.pending).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  expect(house.read().orders[alarm.name]?.pending).toBe(false);
  await vi.advanceTimersByTimeAsync(134_999);
  for (const { name } of [garage, ringing]) expect(house.read().orders[name]?.pending).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  for (const { name } of [garage, ringing]) expect(house.read().orders[name]?.pending).toBe(false);
  clearInterval(pulse);
});

it('starts a fresh 45-second deadline on dismissal, even after a long PIN entry', async () => {
  const ringing = { ...alarm, state: 'ringing' };
  const house = await open([garage, ringing]);
  const pending = () => new Promise<never>(() => {});
  const pad = { ...browserPad, available: true, openGarage: pending, alarmOff: pending };
  const pulse = setInterval(() => { write(': still here\n\n'); }, 15_000);
  void house.askPad(pad, garage.name, 'openGarage');
  house.padVisible(garage.name);
  await vi.advanceTimersByTimeAsync(140_000);
  house.padVisible(undefined);
  void house.askPad(pad, alarm.name, 'alarmOff');
  house.padVisible(alarm.name);
  house.padVisible(undefined);
  await vi.advanceTimersByTimeAsync(44_999);
  for (const { name } of [garage, alarm]) expect(house.read().orders[name]?.pending).toBe(true);
  await vi.advanceTimersByTimeAsync(1);
  for (const { name } of [garage, alarm]) {
    expect(house.read().orders[name]?.pending).toBe(false);
    expect(house.read().orders[name]?.problem).toBeTruthy();
  }
  clearInterval(pulse);
});

it('offers Open after a full minute of moving despite duplicate reports, then clears the warning', async () => {
  const moving = { ...garage, state: 'moving' };
  const house = await open([moving]);
  const pad = { ...browserPad, available: true, openGarage: vi.fn<DoorPad['openGarage']>().mockResolvedValue('done') };
  await vi.advanceTimersByTimeAsync(30_000);
  write('event: device\ndata: ' + JSON.stringify(moving) + '\n\n');
  await vi.advanceTimersByTimeAsync(29_998);
  await house.askPad(pad, garage.name, 'openGarage');
  expect(pad.openGarage).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await house.askPad(pad, garage.name, 'openGarage');
  expect(pad.openGarage).toHaveBeenCalledWith(garage.name);
  write('event: device\ndata: ' + JSON.stringify({ ...garage, state: 'open' }) + '\n\n');
  await vi.advanceTimersByTimeAsync(1);
  expect(house.read().stuck.has(garage.name)).toBe(false);
});

it('ignores a late pad dismissal after a request has ended', async () => {
  const house = await open([garage]);
  const attempt = delayed();
  const pending = house.askPad({ ...browserPad, available: true, openGarage: attempt.call }, garage.name, 'openGarage');
  house.padVisible(garage.name);
  attempt.finish('device_failed');
  await pending;
  const ended = house.read().orders[garage.name];
  expect(ended?.problem).toBeTruthy();
  house.padVisible(undefined);
  expect(house.read().orders[garage.name]).toEqual(ended);
});

it.each(['on', 'unknown'])('keeps the failure when Turn off starts at %s and the alarm starts ringing', async initial => {
  const house = await open([{ ...alarm, state: initial }]);
  const attempt = delayed();
  const pending = house.askPad({ ...browserPad, available: true, alarmOff: attempt.call }, alarm.name, 'alarmOff');
  house.padVisible(alarm.name);
  await report({ ...alarm, state: 'ringing' });
  expect(house.read().orders[alarm.name]).toMatchObject({ pending: true, entering: true });
  house.padVisible(undefined);
  await report({ ...alarm, state: 'unknown' });
  await report({ ...alarm, state: 'ringing' });
  expect(house.read().orders[alarm.name]).toMatchObject({ pending: true, retry: true });
  attempt.finish('device_failed');
  await pending;
  expect(house.read().orders[alarm.name]?.problem).toBeTruthy();
});

it('keeps Opening through movement and reports failure if the garage stays closed', async () => {
  const house = await open([garage]);
  const attempt = delayed();
  const pending = house.askPad({ ...browserPad, available: true, openGarage: attempt.call }, garage.name, 'openGarage');
  await report({ ...garage, state: 'moving' });
  expect(house.read().orders[garage.name]?.pending).toBe(true);
  await report(garage);
  expect(house.read().orders[garage.name]?.pending).toBe(true);
  attempt.finish('device_failed');
  await pending;
  expect(house.read().orders[garage.name]?.problem).toBeTruthy();
});

it('ends Opening at open, even if the pad never answers, and ignores a later failure', async () => {
  const house = await open([garage]);
  const attempt = delayed();
  const pending = house.askPad({ ...browserPad, available: true, openGarage: attempt.call }, garage.name, 'openGarage');
  await report({ ...garage, state: 'open' });
  expect(house.read().orders[garage.name]?.pending).toBe(false);
  await pending;
  attempt.finish('device_failed');
  await vi.advanceTimersByTimeAsync(1);
  expect(house.read().orders[garage.name]?.problem).toBeFalsy();
});

it('requires three continuous seconds of a closed door and an unknown bolt for either order', async () => {
  const sent = vi.fn();
  const missing = { ...lock, state: 'unknown' };
  const house = await open([missing, sensor], sent);
  const unlock = vi.fn(() => Promise.resolve('cancelled' as const));
  const pad = { ...browserPad, available: true, unlock };
  async function tryBoth() {
    await house.order(lock.name, 'locked');
    await house.askPad(pad, lock.name, 'unlock');
  }
  await vi.advanceTimersByTimeAsync(1500);
  await report(lock);
  await report(missing);
  for (const state of ['open', 'unknown']) {
    await report({ ...sensor, state });
    await vi.advanceTimersByTimeAsync(3100);
    await tryBoth();
  }
  await report(sensor);
  await vi.advanceTimersByTimeAsync(1500);
  await report(missing);
  await vi.advanceTimersByTimeAsync(1497);
  await tryBoth();
  expect(unlock).not.toHaveBeenCalled();
  expect(sent).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(1);
  await tryBoth();
  expect(sent).toHaveBeenCalledTimes(1);
  expect(unlock).toHaveBeenCalledWith(lock.name);
  await report({ ...sensor, state: 'open' });
  await tryBoth();
  expect(sent).toHaveBeenCalledTimes(1);
  expect(unlock).toHaveBeenCalledTimes(1);
});

it('keeps Unlocking for a bolt that may miss the frame until it is back, whatever else is reported', async () => {
  const loose: Device = { ...lock, state: 'unlocked', bolt: 'may_not_hold_door' };
  const house = await open([loose, sensor]);
  const pad = { ...browserPad, available: true, unlock: vi.fn(() => new Promise<never>(() => {})) };
  void house.askPad(pad, lock.name, 'unlock');
  await report({ ...loose, alert: 'not_locking' });
  expect(house.read().orders[lock.name]).toMatchObject({ pending: true, action: 'unlock' });
  await report({ ...lock, state: 'unlocked' });
  expect(house.read().orders[lock.name]?.pending).toBe(false);
});

it.each([false, true])('allows Lock to replace an unconfirmed unlock and ignores its late reply, stale padFor %s', async stale => {
  const sent = vi.fn();
  const house = await open([{ ...lock, state: 'unknown' }, sensor], sent);
  await vi.advanceTimersByTimeAsync(3000);
  const attempt = delayed<'door_failed'>();
  const first = house.askPad({ ...browserPad, available: true, unlock: attempt.call }, lock.name, 'unlock');
  expect(attempt.call).toHaveBeenCalledWith(lock.name);
  if (stale) house.padVisible(lock.name);
  await house.order(lock.name, 'locked');
  expect(sent).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(3000);
  await house.order(lock.name, 'locked');
  expect(sent).toHaveBeenCalledTimes(1);
  const replacement = house.read().orders[lock.name];
  attempt.finish('door_failed');
  await first;
  expect(house.read().orders[lock.name]).toBe(replacement);
});

it('locks one of two doors in a room, and neither shows nor asks anything of the other', async () => {
  const sent = vi.fn();
  const door = (name: string): Device[] => [
    { name: name + '-door', kind: 'door', room: 'Boathouse', state: 'closed' },
    { name: name + '-bolt', kind: 'lock', room: 'Boathouse', state: 'unlocked', door: name + '-door' },
  ];
  const [shoreDoor, shoreBolt] = door('mussel') as [Device, Device];
  const house = await open([...door('mussel'), ...door('urchin')], sent);
  const unlock = vi.fn(() => Promise.resolve('cancelled' as const));
  const pad = { ...browserPad, available: true, unlock };
  const read = () => entrances(house.read().devices).map(entry => [entry.id, doorStatus(entry).text]);
  await house.order('mussel-bolt', 'locked');
  expect(sent.mock.calls.map(([path]) => String(path))).toEqual(['/house/devices/mussel-bolt']);
  expect(house.read().orders['urchin-bolt']).toBeUndefined();
  await report({ ...shoreBolt, state: 'locked' });
  expect(read()).toEqual([['door-mussel-bolt', 'Locked and closed'], ['door-urchin-bolt', 'Unlocked']]);
  // An open shore door takes nothing from the pier door.
  await report({ ...shoreDoor, state: 'open' });
  expect(read()).toEqual([['door-mussel-bolt', 'Open'], ['door-urchin-bolt', 'Unlocked']]);

  // Nothing says any more which sensor is on it: no order leaves the page.
  sent.mockClear();
  for (const state of ['unlocked', 'locked']) {
    await report({ name: 'urchin-bolt', kind: 'lock', room: 'Boathouse', state });
    await house.order('urchin-bolt', 'locked');
    await house.askPad(pad, 'urchin-bolt', 'unlock');
  }
  expect(read()).toContainEqual(['door-urchin-bolt', 'Not known']);
  expect(sent).not.toHaveBeenCalled();
  expect(unlock).not.toHaveBeenCalled();
});

const lamps = ['conch', 'limpet', 'whelk', 'winkle'].map((name): Device => ({ name, kind: 'light', state: { on: false } }));

async function grouped(devices: Device[], names = devices.map(d => d.name)) {
  write('event: all\ndata: ' + JSON.stringify({ ...all, devices, catalog: [{ id: 'g', is: 'group', label: 'Lamps', devices: names }] }) + '\n\n');
  await vi.advanceTimersByTimeAsync(1);
}

it('sends one order to each lamp of a group, and neither a refusal nor a missing answer stops the others', async () => {
  const sent = vi.fn((path: string, { signal }: RequestInit) => {
    if (path.endsWith('conch')) return new Promise<Response>((_, reject) => { signal?.addEventListener('abort', () => { reject(new Error('Too late')); }); });
    return Promise.resolve(path.endsWith('limpet')
      ? Response.json({ error: { code: 'no_such_device', message: 'There is no such device.' } }, { status: 404, headers: mark })
      : new Response(null, { status: 204, headers: mark }));
  });
  const house = await open(lamps, sent);
  await grouped(lamps);
  const done = house.orderGroup('g', true);
  await vi.advanceTimersByTimeAsync(1);
  const each = lamps.map(d => '/house/devices/' + d.name);
  expect(sent.mock.calls.map(([path]) => path)).toEqual(each);
  expect(house.read()).toMatchObject({ house: 'connected', orders: {
    conch: { pending: true }, limpet: { pending: false, problem: 'There is no such device.' }, whelk: { pending: false },
  } });
  await vi.advanceTimersByTimeAsync(30_000);
  write(': still here\n\n');
  await vi.advanceTimersByTimeAsync(15_000);
  await done;
  expect(house.read().orders.conch?.problem).toBeTruthy();
  expect(house.read().switching.size).toBe(0);
  expect(sent).toHaveBeenCalledTimes(4);
});

it.each([
  ['is the same', lamps, undefined, 2],
  ['became a plug', lamps.map(d => ({ ...d, kind: 'plug' })), undefined, 1],
  ['left the group', lamps, ['limpet'], 1],
  ['is gone', lamps.slice(1), undefined, 1],
])('asks again for a lamp of a group that had to wait only if it %s', async (_, later, names, times) => {
  const sent = vi.fn(() => Promise.resolve(Response.json({ error: { code: 'busy' } }, { status: 429, headers: mark })));
  const house = await open(lamps, sent);
  await grouped(lamps, ['conch']);
  void house.orderGroup('g', true);
  await vi.advanceTimersByTimeAsync(1);
  expect(sent).toHaveBeenCalledTimes(1);
  await grouped(later, names ?? ['conch']);
  await vi.advanceTimersByTimeAsync(1000);
  expect(sent).toHaveBeenCalledTimes(times);
});

it('switches only fans and lamps with a group, whatever the list says', async () => {
  const sent = vi.fn<(path: string) => Promise<Response>>(() => Promise.resolve(new Response(null, { status: 204, headers: mark })));
  const others = ['plug', 'switch', 'lock', 'garage', 'alarm'].map((kind): Device => ({ name: kind, kind, state: { on: false } }));
  const house = await open(all.devices, sent);
  await grouped([...others, ...all.devices]);
  await house.orderGroup('g', true);
  expect(sent.mock.calls.map(([path]) => path)).toEqual(['/house/devices/gull-fan']);
});

it('only sends names from the current stream, including delayed pictures and app controls', async () => {
  const sent = vi.fn();
  const house = await open([garage, ...all.devices], sent);
  const pad = { ...browserPad, available: true, openGarage: vi.fn(() => Promise.resolve('done' as const)) };
  const picture = house.guardPicture();
  const signal = new AbortController().signal;
  const tryNames = async (fan: string, door: string, name: string) => {
    await house.order(fan, { on: true });
    await house.askPad(pad, door, 'openGarage');
    await expect(picture({ name, label: 'Pond' }, 42, signal)).rejects.toThrow();
  };
  await tryNames('unlisted', 'absent', 'missing');
  expect(sent).not.toHaveBeenCalled();
  expect(pad.openGarage).not.toHaveBeenCalled();
  await tryNames('gull-fan', garage.name, 'pond');
  expect(sent.mock.calls.map(([path]) => String(path))).toEqual(['/house/devices/gull-fan', '/house/cameras/pond/still.jpg?t=42']);
  expect(pad.openGarage).toHaveBeenCalledOnce();
  sent.mockClear();
  pad.openGarage.mockClear();
  write('event: house\ndata: {"house":"silent","since":null}\n\n');
  await vi.advanceTimersByTimeAsync(1);
  await tryNames('gull-fan', garage.name, 'pond');
  expect(sent).not.toHaveBeenCalled();
  expect(pad.openGarage).not.toHaveBeenCalled();
});

it('stops naming things at the first answer that isn’t the house’s, and finds the house again', async () => {
  vi.useFakeTimers();
  let away = false;
  const asked: string[] = [];
  const house = createHouse(path => {
    asked.push(path);
    if (away) return Promise.resolve(Response.json({ error: { code: 'wrong_host', message: 'Not here.' } }, { status: 421 }));
    return Promise.resolve(new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('event: all\ndata: ' + JSON.stringify(all) + '\n\n')); },
    }), { headers: { 'Content-Type': 'text/event-stream' } }));
  });
  stop = house.start();
  const picture = () => house.guardPicture()({ name: 'pond', label: 'Pond' }, 42, new AbortController().signal);
  for (const ask of [picture, () => house.order('gull-fan', { on: true })]) {
    away = false;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(house.read().house).toBe('connected');
    away = true;
    asked.length = 0;
    await ask().catch(() => undefined);
    expect(house.read()).toMatchObject({ house: 'silent', devices: [{ state: 'unknown' }] });
    await house.order('gull-fan', { on: true });
    await expect(picture()).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(asked.filter(path => path !== '/house/changes')).toHaveLength(1);
  }
});

it('starts a new round when silence and a fresh list arrive in one piece', async () => {
  const house = await open();
  const { round } = house.read();
  write('event: house\ndata: {"house":"silent","since":null}\n\nevent: house\ndata: {"house":"connected","since":null}\n\nevent: all\ndata: ' + JSON.stringify(all) + '\n\n');
  await vi.advanceTimersByTimeAsync(1);
  expect(house.read()).toMatchObject({ house: 'connected', round: round + 1 });
});
