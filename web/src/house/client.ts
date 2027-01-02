import { accessStatus, canAsk, padRequests, retryDelay, type Order, type PadAction } from './access';
import type { LoadPicture } from './frames';
import { here, houseMark, openStream, quietMs, waitFor, type Send, type Stream } from './stream';
import { doorActions, entrances } from './doors';

// The agent is a separate, same-origin service. OpenCozy's /api still uses src/api/client.
export interface DoorPad {
  readonly available: boolean;
  unlock(device: string): Promise<'done' | 'cancelled' | 'paused' | 'door_failed' | 'house_silent'>;
  showCameras?(): Promise<'done' | 'cancelled' | 'paused' | 'house_silent'>;
  openGarage(device: string): Promise<'done' | 'cancelled' | 'paused' | 'device_failed' | 'house_silent'>;
  alarmOn(device: string): Promise<'done' | 'ringing' | 'device_failed' | 'house_silent'>;
  alarmOff(device: string): Promise<'done' | 'cancelled' | 'paused' | 'device_failed' | 'house_silent'>;
}

export const browserPad: DoorPad = {
  available: false,
  unlock: () => Promise.resolve('cancelled'),
  openGarage: () => Promise.resolve('cancelled'),
  alarmOn: () => Promise.resolve('device_failed'),
  alarmOff: () => Promise.resolve('cancelled'),
};

export type Setting = { on: boolean; brightness?: number; speed?: number };
export type Device = {
  name: string;
  label?: string;
  room?: string;
  kind: string;
  state: string | Setting | { fahrenheit: number } | null;
  alert?: 'jammed' | 'not_locking';
  needs_a_look?: ('lock_failed' | 'not_locked_for_too_long')[];
  bolt?: 'may_not_hold_door';
  /** Only on a lock: the name of the sensor on its door, when this screen may see that one too. */
  door?: string;
};

export interface Camera {
  name: string;
  label: string;
  room?: string;
  needs_pin: boolean;
  moved_at: string | null;
}

export interface PlanTask {
  title: string;
  minute: number | null;
}

export interface PlanData {
  overdue: PlanTask[];
  today: PlanTask[];
  more: number;
  start: string;
  projects: { name: string; minutes: number; goal_hours: number }[];
}

export type Plans =
  | { status: 'loading' }
  | { status: 'unknown'; last_ok: string | null; age_seconds: number | null }
  | { status: 'ready'; last_ok: string; age_seconds: number; stale: boolean; data: PlanData };

// A missing or malformed privacy flag must not start an image request.
export function needsPin(camera: Partial<Camera>) {
  return camera.needs_pin !== false;
}

/** What the ID of a card stands for, as the agent says it. Never a state, and none of it leaves this screen. */
export type Entry = { id: string } & (
  | { is: 'device' | 'room' | 'camera'; name: string }
  | { is: 'cameras' }
  | { is: 'group'; label: string; devices: string[] }
);

export interface Snapshot {
  house: 'connected' | 'silent';
  /** Configured by the house, independent of the device readings. */
  plans_owner?: string | null;
  since: string | null;
  rooms: string[];
  devices: Device[];
  cameras: Camera[];
  catalog: Entry[];
}

export type { Send } from './stream';
type View = Snapshot & {
  /** A nudge to read again, never the plans themselves. */
  plansRevision?: number;
  /** Goes up each time the readings are lost. An open camera or its PIN never outlives a round. */
  round: number;
  orders: Partial<Record<string, Order>>;
  stuck: ReadonlySet<string>;
  unknownBolts: ReadonlySet<string>;
  /** The groups whose devices are getting their orders now. */
  switching: ReadonlySet<string>;
};

export function label(device: Pick<Device, 'name' | 'label'>) {
  const words = device.name.replaceAll(/[-_]/g, ' ');
  return device.label || words.charAt(0).toUpperCase() + words.slice(1);
}

/** Two rooms can each have a "Ceiling fan". */
export const placed = (device: Device) => [label(device), device.room].filter(Boolean).join(' · ');

/** Only fans and lamps, whatever the list says: a plug can be something that heats. */
export function members(view: Snapshot, entry: Entry): Device[] {
  if (entry.is !== 'group') return [];
  return entry.devices.flatMap(name => view.devices.filter(d => d.name === name && (d.kind === 'fan' || d.kind === 'light')));
}

const noAnswer = 'No answer. Check before trying again.';
const empty: View = { round: 0, house: 'silent', since: null, rooms: [], devices: [], cameras: [], catalog: [], orders: {}, stuck: new Set(), unknownBolts: new Set(), switching: new Set() };

// EventSource hides comment heartbeats. Read complete lines including comments, even
// when a UTF-8 character, CRLF or a single event is split between network reads.
async function listen(response: Response, heard: () => void, event: (name: string, data: string) => void) {
  if (!response.body) return;
  const lines = response.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = '';
  let name = '';
  let data: string[] = [];
  for (;;) {
    const chunk = await lines.read();
    if (chunk.done) return;
    rest += chunk.value;
    let end: number;
    while ((end = rest.indexOf('\n')) >= 0) {
      const line = rest.slice(0, end).replace(/\r$/, '');
      rest = rest.slice(end + 1);
      heard();
      if (line === '') {
        if (data.length) event(name, data.join('\n'));
        name = '';
        data = [];
      } else if (line.startsWith('event:')) name = line.slice(6).trim();
      else if (line.startsWith('data:')) data.push(line.slice(5).trimStart());
    }
  }
}

export function createHouse(send: Send = here) {
  let view = empty;
  const listeners = new Set<() => void>();
  let connection: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let retry: ReturnType<typeof setTimeout>;
  let watch: ReturnType<typeof setInterval>;
  let lastLine = 0;
  let misses = 0;
  let round = 0;
  const jobs = new Map<string, AbortController>();

  const pads = padRequests(setOrder);
  const notices = new Map<string, ReturnType<typeof setTimeout>>();
  const moving = sustained('stuck', retryDelay.openGarage);
  const unknownBolts = sustained('unknownBolts', retryDelay.unlock);

  // A repeated report keeps the original deadline. Leaving the state or
  // losing the stream starts the wait over, even when the card is hidden.
  function sustained(field: 'stuck' | 'unknownBolts', ms: number) {
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    return (names: Set<string>) => {
      const ready = new Set(view[field]);
      for (const [name, timer] of timers) {
        if (names.has(name)) continue;
        clearTimeout(timer);
        timers.delete(name);
        ready.delete(name);
      }
      for (const name of names) {
        if (timers.has(name)) continue;
        timers.set(name, setTimeout(() => {
          publish({ ...view, [field]: new Set([...view[field], name]) });
        }, ms));
      }
      return ready;
    };
  }

  function publish(next: Omit<View, 'round'>) {
    view = { ...next, round };
    for (const callback of listeners) callback();
  }

  function setOrder(name: string, order: Order) {
    clearTimeout(notices.get(name));
    notices.delete(name);
    if (order.problem) {
      notices.set(name, setTimeout(() => {
        notices.delete(name);
        if (view.orders[name] === order) setOrder(name, { pending: false });
      }, 10_000));
    }
    publish({ ...view, orders: { ...view.orders, [name]: order } });
  }

  function report(snapshot: Snapshot, changed?: Device) {
    const next = { ...view, ...snapshot };
    const orders = { ...view.orders };
    for (const device of changed ? [changed] : next.devices) {
      const { name, state } = device;
      const order = pads.report(device);
      if (device.kind === 'lock' && state === 'locked' && !device.bolt && jobs.has(name)) {
        jobs.get(name)?.abort();
        jobs.delete(name);
        orders[name] = { pending: false };
      } else if (order) orders[name] = order;
      else if (orders[name]?.problem && state !== 'unknown' && (changed || view.house === 'connected')) {
        orders[name] = { pending: false };
      }
    }
    const garages = next.devices.filter(d => d.kind === 'garage' && d.state === 'moving');
    const bolts = entrances(next.devices).flatMap(({ sensor, lock }) =>
      sensor?.state === 'closed' && lock?.state === 'unknown' ? [lock.name] : []);
    publish({ ...next, orders, stuck: moving(new Set(garages.map(d => d.name))), unknownBolts: unknownBolts(new Set(bolts)) });
  }

  function forget(since: string | null, latest?: Snapshot) {
    const snapshot = latest ?? view;
    if (view.house === 'connected') round++;
    for (const job of jobs.values()) job.abort();
    jobs.clear();
    moving(new Set());
    unknownBolts(new Set());
    // Drop readings and ordinary jobs. The app can still answer an open pad.
    const orders = Object.fromEntries(Object.entries(view.orders).filter(([name, order]) => pads.has(name) || order?.problem));
    publish({
      ...empty, orders, rooms: snapshot.rooms, since: since ?? view.since ?? new Date().toISOString(),
      plans_owner: latest?.plans_owner ?? null,
      devices: snapshot.devices.map(({ name, kind, room, label, door }) => ({
        name, kind, ...(room && { room }), ...(label && { label }), ...(door && { door }), state: 'unknown',
      })),
      cameras: snapshot.cameras.map(camera => ({ ...camera, moved_at: null })), catalog: snapshot.catalog,
    });
  }

  function receive(name: string, data: string) {
    if (name === 'all') {
      const { catalog = [], ...rest } = JSON.parse(data) as Omit<Snapshot, 'catalog'> & Partial<Snapshot>;
      const all = { plans_owner: null, ...rest, catalog };
      misses = 0;
      if (all.house === 'connected') report(all);
      else forget(all.since, all);
    } else if (name === 'plans' && view.plans_owner) {
      publish({ ...view, plansRevision: (view.plansRevision ?? 0) + 1 });
    } else if (name === 'house') {
      // Even 'connected' must wait for a fresh all. Never revive old readings.
      const status = JSON.parse(data) as Pick<Snapshot, 'since'>;
      forget(status.since, view);
    } else if (view.house === 'connected') {
      if (name === 'device') {
        const device = JSON.parse(data) as Device;
        // Another kind under the same name is another thing. Only a new list says in which card it is.
        if (view.devices.some(d => d.name === device.name && d.kind !== device.kind)) {
          if (connection) lost(connection);
          return;
        }
        report({ ...view, devices: view.devices.map(d => d.name === device.name ? device : d) }, device);
      } else if (name === 'camera') {
        const camera = JSON.parse(data) as Camera;
        publish({ ...view, cameras: view.cameras.map(c => c.name === camera.name ? camera : c) });
      }
    }
  }

  function lost(current: AbortController) {
    if (connection !== current) return;
    clearTimeout(timer);
    current.abort();
    connection = undefined;
    forget(view.since ?? new Date(lastLine).toISOString());
    retry = setTimeout(connect, waitFor(misses++));
  }

  // Somebody is looking again: don't sit out the rest of a long wait.
  function wake() {
    checkTime();
    if (connection || document.hidden) return;
    clearTimeout(retry);
    connect();
  }

  function checkTime() {
    if (connection && Date.now() - lastLine >= quietMs) lost(connection);
  }

  function connect(initial?: Stream) {
    const current = initial?.controller ?? new AbortController();
    connection = current;
    function heartbeat() {
      lastLine = Date.now();
      clearTimeout(timer);
      timer = setTimeout(() => { lost(current); }, quietMs);
    }
    heartbeat();
    if (initial) lastLine = initial.started;
    async function read() {
      const response = initial?.response ?? await openStream(send, current, true);
      if (connection !== current || !response) return;
      await listen(response, () => {
        checkTime();
        if (connection === current) heartbeat();
      }, (name, data) => {
        if (connection === current) receive(name, data);
      });
    }
    void read().then(() => { lost(current); }, () => { lost(current); });
  }

  // Every way a name can leave the page (including a delayed picture
  // request or an installed control) goes through this live inventory.
  function named<K extends 'devices' | 'cameras'>(group: K, name: string): Snapshot[K][number] | undefined {
    checkTime();
    if (!connection || view.house !== 'connected' || !/^[a-z0-9-]{1,40}$/.test(name)) return;
    return view[group].find(item => item.name === name);
  }

  // An answer without the house's mark comes from somewhere else: the page
  // moved to another network. Stop then, before another name goes out.
  async function ask(path: string, init: RequestInit) {
    const current = connection;
    const response = await send(path, { ...init, cache: 'no-store', mode: 'same-origin', redirect: 'manual' });
    if (response.headers.has(houseMark)) return response;
    if (current) lost(current);
    throw new Error('Not the house');
  }

  async function plans(owner: string, signal: AbortSignal) {
    checkTime();
    const current = connection;
    if (!current || !owner || view.plans_owner !== owner) throw new Error('No plans');
    const response = await ask('/house/plans', { signal });
    if (!response.ok) throw new Error('No plans');
    const result = await response.json() as Plans;
    if (connection !== current || view.plans_owner !== owner) throw new Error('No plans');
    return result;
  }

  // These refusals mean that our list is old. Only a new one can end that.
  // One lost device of a group only says so, and the others get their orders.
  async function refusal(response: Response, inGroup = false) {
    const current = connection;
    const old = inGroup ? ['house_silent'] : ['not_found', 'no_such_device', 'house_silent'];
    const error = await response.json().then((body: { error?: { code?: string; message?: string } } | null) => body?.error, () => undefined);
    if (current && old.includes(error?.code ?? '')) lost(current);
    return error?.message;
  }

  // Share one decoded frame between the thumbnail and the open camera.
  const loadStill: LoadPicture = async (camera, at, signal) => {
    const path = '/house/cameras/' + encodeURIComponent(camera.name) + '/still.jpg?t=' + String(at);
    const response = await ask(path, { signal });
    if (!response.ok) {
      await refusal(response);
      throw new Error('No picture');
    }
    const image = await createImageBitmap(await response.blob());
    return { image, title: label(camera) };
  };

  function guardPicture(load: LoadPicture = loadStill): LoadPicture {
    return (source, at, signal) => {
      const camera = named('cameras', source.name);
      if (!camera || (needsPin(camera) && !source.approved)) return Promise.reject(new Error('No picture'));
      return load(camera, at, signal);
    };
  }

  function allowedDoorActions(device: Device, padAvailable: boolean) {
    const door = entrances(view.devices).find(entry => entry.lock === device);
    return door ? doorActions(door, padAvailable, view.unknownBolts.has(device.name), view.orders[device.name]) : [];
  }

  // Keep progress with the screen, even when a card moves or changes columns.
  // Only a live report can change the reading, including after a 'ringing' reply.
  async function askPad(pad: DoorPad, name: string, action: PadAction) {
    const device = named('devices', name);
    if (!device || !pad.available || jobs.has(name)) return;
    if (action === 'unlock') {
      if (!allowedDoorActions(device, true).includes('Unlock')) return;
    } else {
      const stuck = view.stuck.has(name);
      if (!canAsk(device, action, view.orders[name], stuck) ||
          !accessStatus(device, true, stuck).actions.includes(action)) return;
    }
    return pads.start(pad, device, action);
  }

  // A 204 ends the wait. Only the stream changes what the switch or lock says.
  // The agent takes only so many at once. One of a group waits for its turn,
  // as long as it still belongs there: it can become something else meanwhile.
  async function order(name: string, state: Setting | 'locked', belongs?: () => boolean) {
    const device = named('devices', name);
    if (!device || jobs.has(name)) return;
    if (device.kind === 'garage' || device.kind === 'alarm') return;
    if (state === 'locked') {
      if (!allowedDoorActions(device, false).includes('Lock')) return;
      pads.replace(name);
    } else if (device.kind === 'lock' || !device.state || typeof device.state !== 'object' || !('on' in device.state) || typeof device.state.on !== 'boolean' || typeof state.on !== 'boolean') return;
    const job = new AbortController();
    jobs.set(name, job);
    setOrder(name, { pending: true });
    const timeout = setTimeout(() => { job.abort(); }, 45_000);
    let answer: Order = { pending: false };
    try {
      const patch = () => ask('/house/devices/' + encodeURIComponent(name), {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state }), signal: job.signal,
      });
      let response = await patch();
      while (belongs && response.status === 429) {
        await new Promise(resolve => setTimeout(resolve, 1000));
        if (!belongs()) return;
        response = await patch();
      }
      if (response.status !== 204) answer = { pending: false, problem: await refusal(response, !!belongs) || noAnswer };
    } catch {
      answer = { pending: false, problem: noAnswer };
    } finally {
      clearTimeout(timeout);
      if (jobs.get(name) === job) {
        jobs.delete(name);
        setOrder(name, answer);
      }
    }
  }

  // There is no order for a group, so each device keeps its own rights and its
  // own answer. Nothing is sent to one that isn't known. Two at a time, so that
  // one without an answer doesn't hold up the rest. Not more: a browser has six
  // connections to the agent, and a lock order needs a free one.
  async function orderGroup(id: string, on: boolean) {
    const { round: started, switching } = view;
    if (switching.has(id)) return;
    const group = () => view.catalog.flatMap(entry => entry.id === id ? members(view, entry) : []);
    const belongs = (name: string) => {
      const device = named('devices', name);
      return !!device && view.round === started && group().some(d => d === device);
    };
    const names = group().map(d => d.name);
    async function next() {
      for (let name = names.shift(); name; name = names.shift()) {
        const mine = name;
        if (belongs(mine)) await order(mine, { on }, () => belongs(mine));
      }
    }
    publish({ ...view, switching: new Set([...switching, id]) });
    await Promise.all([next(), next()]);
    if (view.round !== started) return;
    publish({ ...view, switching: new Set([...view.switching].filter(other => other !== id)) });
  }

  return {
    read: () => view,
    plans,
    order,
    orderGroup,
    askPad,
    guardPicture,
    padVisible: pads.visible,
    subscribe: (callback: () => void) => {
      listeners.add(callback);
      return () => { listeners.delete(callback); };
    },
    start(initial?: Stream) {
      connect(initial);
      // Timers stand still while the computer sleeps, and a page that stayed open isn't told.
      watch = setInterval(checkTime, 1000);
      if (typeof window !== 'undefined') {
        window.addEventListener('pageshow', wake);
        document.addEventListener('visibilitychange', wake);
      }
      return () => {
        if (typeof window !== 'undefined') {
          window.removeEventListener('pageshow', wake);
          document.removeEventListener('visibilitychange', wake);
        }
        clearInterval(watch);
        clearTimeout(timer);
        clearTimeout(retry);
        connection?.abort();
        connection = undefined;
        pads.stop();
        for (const timeout of notices.values()) clearTimeout(timeout);
        notices.clear();
        view = { ...view, orders: {} };
        forget(null);
      };
    },
  };
}

export type House = ReturnType<typeof createHouse>;
