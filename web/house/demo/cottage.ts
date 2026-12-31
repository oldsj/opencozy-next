import type { Camera, Device, DoorPad, Send, Setting, Snapshot } from '../src/client';
import type { HouseId } from '../src/views';

export const doorStates = ['Locked', 'Unlocked', 'Open', 'Jammed', 'Locking failed', 'Unlocked too long', 'Loose bolt', 'Not known'] as const;
export type DoorState = typeof doorStates[number];
const fan = (name: string, room: string, on: boolean): Device =>
  ({ name, room, label: 'Ceiling fan', kind: 'fan', state: { on, speed: 40 } });
const camera = (name: string, label: string, room = 'Outside', needs_pin = false): Camera => ({
  name, label, room, needs_pin, moved_at: name === 'garden-gate' ? clock(16) : null,
});

export function clock(minute: number) {
  const when = new Date();
  when.setHours(16, minute, 0, 0);
  return when.toISOString();
}

const cottage: Snapshot = {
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
    { name: 'barnacle-bolt', room: 'Hall', label: 'Front door', kind: 'lock', state: 'locked' },
    { name: 'pelican-garage', room: 'Outside', label: 'Garage door', kind: 'garage', state: 'closed' },
    { name: 'foghorn-alarm', room: 'Hall', label: 'Alarm', kind: 'alarm', state: 'off' },
    { name: 'den-air', room: 'Den', label: 'Temperature', kind: 'temperature', state: { fahrenheit: 69 } },
    { name: 'kitchen-air', room: 'Kitchen', label: 'Temperature', kind: 'temperature', state: { fahrenheit: 71 } },
  ],
  cameras: [camera('garden-gate', 'Garden gate'), camera('front-step', 'Front step', 'Hall'),
    camera('pond', 'Pond'), camera('shed', 'Shed'), camera('den', 'Den', 'Den', true)],
};

function refuse(code: string, message: string) {
  return Response.json({ error: { code, message } }, { status: 403 });
}

function setLock(lock: Device, value: DoorState) {
  delete lock.alert;
  delete lock.needs_a_look;
  delete lock.bolt;
  lock.state = 'unlocked';
  switch (value) {
    case 'Locked': lock.state = 'locked'; break;
    case 'Loose bolt':
      lock.state = 'locked';
      lock.bolt = 'may_not_hold_door';
      break;
    case 'Jammed':
      lock.state = 'jammed';
      lock.alert = 'jammed';
      break;
    case 'Locking failed':
      lock.alert = 'not_locking';
      lock.needs_a_look = ['lock_failed'];
      break;
    case 'Unlocked too long': lock.needs_a_look = ['not_locked_for_too_long']; break;
    case 'Not known': lock.state = 'unknown'; break;
    case 'Open': case 'Unlocked': break;
  }
}

// A single tab stands for the whole cottage. The page sees only the wire protocol.
export function makeCottage() {
  const state = structuredClone(cottage);
  const streams = new Set<(event: string, value: unknown) => void>();
  let fail = false;
  function emit(event: string, value: unknown) {
    for (const send of streams) send(event, value);
  }
  function closed(lock: Device) {
    return state.devices.some(d => d.kind === 'door' && d.room === lock.room && d.state === 'closed');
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
    } else if (typeof device.state === 'object' && 'on' in device.state && typeof change === 'object') {
      device.state = { ...device.state, ...change };
    } else return refuse('not_allowed', 'That can’t be changed.');
    emit('device', device);
    return new Response(null, { status: 204 });
  };
  const latest = new Map<Device, symbol>();
  function door(value: DoorState) {
    for (const d of state.devices) {
      if (d.name === 'driftwood-door') d.state = value === 'Open' ? 'open' : 'closed';
      else if (d.name === 'barnacle-bolt') setLock(d, value);
      else continue;
      latest.delete(d);
      emit('device', d);
    }
  }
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
    send, door, ...controls,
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
    secondDoor(show: boolean) {
      if (show === state.devices.some(d => d.name === 'shell-door')) return;
      if (show) state.devices.push(
        { name: 'shell-door', room: 'Deck', label: 'Deck door', kind: 'door', state: 'closed' },
        { name: 'tide-bolt', room: 'Deck', label: 'Deck door', kind: 'lock', state: 'unlocked' },
      );
      else state.devices = state.devices.filter(d => d.name !== 'shell-door' && d.name !== 'tide-bolt');
      emit('all', state);
    },
    failNext() { fail = true; },
    silent(quiet: boolean) {
      if ((state.house === 'silent') === quiet) return;
      state.house = quiet ? 'silent' : 'connected';
      state.since = quiet ? clock(10) : null;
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

// This lookup belongs to the local agent. An ID stays bound to one card,
// including while that device is missing. Only IDs go into a saved view.
export const houseIds = new Map<string, HouseId>([
  ['door-barnacle-bolt', 'h1'], ['cameras', 'h2'], ['room-Deck', 'h3'],
  ['rules', 'h4'], ['room-Den', 'h5'], ['room-Kitchen', 'h6'],
  ['camera-garden-gate', 'h7'], ['camera-front-step', 'h8'], ['camera-pond', 'h9'],
  ['camera-shed', 'h10'], ['camera-den', 'h11'], ['door-tide-bolt', 'h12'],
  ['garage-pelican-garage', 'h13'], ['alarm-foghorn-alarm', 'h14'],
]);

export const initialList = {
  devices: [...cottage.devices.map(d => d.name), 'shell-door', 'tide-bolt'],
  cameras: cottage.cameras.map(c => c.name),
  rules: true,
};
