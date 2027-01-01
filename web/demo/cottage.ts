import type { Camera, Device, DoorPad, Entry, Send, Setting, Snapshot } from '../src/house/client';
import { houseMark } from '../src/house/stream';
import { houseIds } from './house-ids';
import { plans, type Example } from './Plans';

type DoorState = 'Locked' | 'Unlocked' | 'Locking failed' | 'Not known';
const fan = (name: string, room: string, on: boolean): Device =>
  ({ name, room, label: 'Ceiling fan', kind: 'fan', state: { on, speed: 40 } });
const camera = (name: string, label: string, room = 'Outside', needs_pin = false): Camera => ({
  name, label, room, needs_pin, moved_at: name === 'garden-gate' ? new Date(Date.now() - 4 * 60_000).toISOString() : null,
});

const is = (is: 'device' | 'room' | 'camera', list: Record<string, string>) =>
  Object.entries(list).map(([name, id]): Entry => ({ id, is, name }));

const cottage: Snapshot = {
  plans_owner: 'adult-1',
  house: 'connected', since: null, rooms: ['Deck', 'Den', 'Kitchen', 'Hall', 'Outside'],
  devices: [
    fan('gull-fan', 'Deck', true),
    { name: 'jellyfish-lamp', room: 'Deck', label: 'Porch light', kind: 'light', state: { on: true, brightness: 80 } },
    fan('porthole-fan', 'Den', false),
    { name: 'lantern-fish', room: 'Den', label: 'Reading light', kind: 'light', state: { on: false, brightness: 60 } },
    fan('mermaid-fan', 'Kitchen', false),
    { name: 'whale-kettle', room: 'Kitchen', label: 'Kettle', kind: 'plug', state: { on: false } },
    { name: 'kelp-sink', room: 'Kitchen', label: 'Sink', kind: 'leak', state: 'dry' },
    { name: 'driftwood-door', room: 'Hall', label: 'Front door', kind: 'door', state: 'closed' },
    { name: 'barnacle-bolt', room: 'Hall', label: 'Front door', kind: 'lock', state: 'locked', door: 'driftwood-door' },
    { name: 'pelican-garage', room: 'Outside', label: 'Garage door', kind: 'garage', state: 'closed' },
    { name: 'foghorn-alarm', room: 'Hall', label: 'Alarm', kind: 'alarm', state: 'off' },
    { name: 'den-air', room: 'Den', label: 'Temperature', kind: 'temperature', state: { fahrenheit: 69 } },
    { name: 'kitchen-air', room: 'Kitchen', label: 'Temperature', kind: 'temperature', state: { fahrenheit: 71 } },
  ],
  cameras: [camera('garden-gate', 'Garden gate'), camera('front-step', 'Front step', 'Hall'),
    camera('pond', 'Pond'), camera('shed', 'Shed'), camera('den', 'Den', 'Den', true)],
  catalog: [
    ...is('device', {
      'barnacle-bolt': houseIds.bolt, 'driftwood-door': houseIds.door, 'pelican-garage': houseIds.garage, 'foghorn-alarm': houseIds.alarm,
      'gull-fan': 'a5r1q8x3ndt7', 'jellyfish-lamp': 'm9e2w6y0hv4c', 'porthole-fan': 'g1k7z3u5pb8s', 'lantern-fish': 'x8d4t0f2ljq6',
      'mermaid-fan': 'r6c9n1a7ow3y', 'whale-kettle': 'h3v5s8m2ge0i', 'kelp-sink': 'z0j6p4b9yk1u', 'den-air': 'w2x7f5r3cn8d',
      'kitchen-air': 'e4l1o9t6qs0a',
    }),
    ...is('room', { Deck: 'n5g8i2v7hm1z', Den: 'f9a3k6j0xr4w', Kitchen: 'u1p7e5c2yd9b', Hall: 's8o4q0w3tl6g', Outside: 'y6b2h1n9vz5k' }),
    ...is('camera', { 'garden-gate': 'c7m0u4r8ie3x', 'front-step': 'j2t9d5f1ga6p', pond: 'l4y3s7o0wk8n', shed: 'i8q6v2z5bh9e', den: 'o1x5r9a4cj7t' }),
    { id: houseIds.cameras, is: 'cameras' },
    { id: houseIds.lamps, is: 'group', label: 'Porch and den lamps', devices: ['jellyfish-lamp', 'lantern-fish'] },
    { id: houseIds.fans, is: 'group', label: 'Ceiling fans', devices: ['gull-fan', 'porthole-fan', 'mermaid-fan'] },
  ],
};

function refuse(code: string, message: string) {
  return Response.json({ error: { code, message } }, { status: 403, headers: { [houseMark]: '1' } });
}

function setLock(lock: Device, value: DoorState) {
  delete lock.alert;
  delete lock.needs_a_look;
  delete lock.bolt;
  lock.state = 'unlocked';
  switch (value) {
    case 'Locked': lock.state = 'locked'; break;
    case 'Locking failed':
      lock.alert = 'not_locking';
      lock.needs_a_look = ['lock_failed'];
      break;
    case 'Not known': lock.state = 'unknown'; break;
    case 'Unlocked': break;
  }
}

// A single tab stands for the whole cottage. The page sees only the wire protocol.
function makeCottage() {
  const state = structuredClone(cottage);
  let example: Example = 'usual';
  let chosenAt = Date.now();
  const streams = new Set<(event: string, value: unknown) => void>();
  let fail = false;
  function emit(event: string, value: unknown) {
    for (const send of streams) send(event, value);
  }
  function closed(lock: Device) {
    return state.devices.some(d => d.kind === 'door' && d.name === lock.door && d.state === 'closed');
  }
  function stream(signal: AbortSignal | null | undefined) {
    const encoder = new TextEncoder();
    let close: () => void;
    const body = new ReadableStream({
      start(controller) {
        const send = (event: string, value: unknown) => {
          controller.enqueue(encoder.encode('event: ' + event + '\ndata: ' + JSON.stringify(value) + '\n\n'));
        };
        streams.add(send);
        send('all', state);
        const pulse = setInterval(() => { controller.enqueue(encoder.encode(': still here\n\n')); }, 15_000);
        close = () => {
          clearInterval(pulse);
          streams.delete(send);
        };
        signal?.addEventListener('abort', () => { close(); controller.close(); }, { once: true });
      },
      cancel() { close(); },
    });
    return new Response(body, { headers: { 'Content-Type': 'text/event-stream' } });
  }
  const send: Send = async (path, init) => {
    if (path === '/house/changes') return stream(init.signal);
    if (path === '/house/plans') return Response.json(plans(example, chosenAt), { headers: { [houseMark]: '1' } });
    if (init.method !== 'PATCH' || typeof init.body !== 'string') return refuse('not_allowed', 'Not available.');
    const { state: change } = JSON.parse(init.body) as { state: Setting | string };
    if (change === 'unlocked') return refuse('door_needs_app', 'Use the app to unlock.');
    if (change === 'open' || change === 'off' || change === 'on') return refuse('needs_app', 'Use the app.');
    await new Promise(resolve => setTimeout(resolve, 750));
    if (init.signal?.aborted || state.house === 'silent') return refuse('house_silent', 'No word from the house.');
    const device = state.devices.find(d => '/house/devices/' + encodeURIComponent(d.name) === path);
    if (!device) return refuse('no_such_device', 'No such device.');
    if (fail) {
      fail = false;
      if (device.kind === 'lock' && change === 'locked') {
        setLock(device, 'Locking failed');
        emit('device', device);
        return refuse('device_failed', 'Locking failed.');
      }
      return refuse('device_failed', 'No answer. Try again.');
    }
    if (device.kind === 'lock' && change === 'locked') {
      if (!closed(device)) return refuse('door_open', 'Close the door first.');
      if (device.state !== 'unlocked' && device.state !== 'unknown') return refuse('jammed', 'Check the lock.');
      latest.delete(device);
      setLock(device, 'Locked');
    } else if (device.state !== null && typeof device.state === 'object' && 'on' in device.state && typeof change === 'object') {
      device.state = { ...device.state, ...change };
    } else return refuse('not_allowed', 'That can’t be changed.');
    emit('device', device);
    return new Response(null, { status: 204, headers: { [houseMark]: '1' } });
  };
  const latest = new Map<Device, symbol>();
  function report(device: Device, reading: Device['state']) {
    device.state = reading;
    emit('device', device);
  }
  async function change(device: Device, target: 'open' | 'on' | 'off' | 'unlocked') {
    const initial = device.state;
    const missed = fail;
    fail = false;
    const request = Symbol();
    latest.set(device, request);
    // An unlock clears the old bolt reading as soon as the lock takes it.
    if (target === 'unlocked') {
      setLock(device, 'Not known');
      emit('device', device);
      await new Promise(resolve => setTimeout(resolve, 1500));
      if (latest.get(device) !== request) return 'device_failed';
      if (missed) {
        await new Promise(resolve => setTimeout(resolve, 20_000));
        return 'device_failed';
      }
      setLock(device, 'Unlocked');
      emit('device', device);
      return 'done';
    }
    await new Promise(resolve => setTimeout(resolve, 1200));
    if (latest.get(device) !== request) return 'device_failed';
    report(device, 'unknown');
    await new Promise(resolve => setTimeout(resolve, 1200));
    if (latest.get(device) !== request) return 'device_failed';
    if (target === 'open') {
      report(device, 'moving');
      await new Promise(resolve => setTimeout(resolve, 1800));
      if (latest.get(device) !== request) return 'device_failed';
    }
    if (missed) {
      if (target === 'on') return 'device_failed';
      report(device, target === 'open' ? 'closed' : initial === 'unknown' ? 'ringing' : initial);
      await new Promise(resolve => setTimeout(resolve, 20_000));
      return 'device_failed';
    }
    report(device, target);
    return 'done';
  }
  const controls: Pick<DoorPad, 'openGarage' | 'alarmOn' | 'alarmOff'> = {
    async openGarage(name) {
      if (state.house === 'silent') return 'house_silent';
      const garage = state.devices.find(d => d.name === name && d.kind === 'garage');
      if (!garage || garage.state === 'open') return 'device_failed';
      return change(garage, 'open');
    },
    async alarmOn(name) {
      if (state.house === 'silent') return 'house_silent';
      const alarm = state.devices.find(d => d.name === name && d.kind === 'alarm');
      if (!alarm) return 'device_failed';
      if (alarm.state === 'ringing') return 'ringing';
      return change(alarm, 'on');
    },
    async alarmOff(name) {
      if (state.house === 'silent') return 'house_silent';
      const alarm = state.devices.find(d => d.name === name && d.kind === 'alarm');
      if (!alarm) return 'device_failed';
      return change(alarm, 'off');
    },
  };
  return {
    send, ...controls,
    get example() { return example; },
    choose(next: Example) {
      example = next;
      chosenAt = Date.now();
      emit('plans', {});
    },
    unknownBolt() {
      const bolt = state.devices.find(d => d.kind === 'lock');
      if (!bolt) return;
      latest.delete(bolt);
      setLock(bolt, 'Not known');
      emit('device', bolt);
    },
    ring() {
      const alarm = state.devices.find(d => d.kind === 'alarm');
      if (!alarm || alarm.state === 'ringing') return;
      latest.delete(alarm);
      // Stage the whole scene, including someone turning the alarm on first.
      if (alarm.state !== 'on') report(alarm, 'on');
      report(alarm, 'ringing');
    },
    stall() {
      const garage = state.devices.find(d => d.kind === 'garage');
      if (!garage || garage.state === 'open') return;
      latest.delete(garage);
      report(garage, 'moving');
    },
    failNext() { fail = true; },
    silent(quiet: boolean) {
      if ((state.house === 'silent') === quiet) return;
      state.house = quiet ? 'silent' : 'connected';
      state.since = quiet ? new Date().toISOString() : null;
      emit('house', { house: state.house, since: state.since });
      if (!quiet) emit('all', state);
    },
    // The stand-in for the installed app speaks straight to this made-up house.
    async unlock(name: string) {
      if (state.house === 'silent') return 'house_silent';
      const lock = state.devices.find(d => d.name === name && d.kind === 'lock');
      if (!lock || (lock.state !== 'locked' && lock.state !== 'unknown') || !closed(lock)) return 'door_failed';
      return await change(lock, 'unlocked') === 'done' ? 'done' : 'door_failed';
    },
  } as const;
}
export const agent = makeCottage();
