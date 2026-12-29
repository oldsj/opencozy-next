// The agent is a separate, same-origin service. OpenCozy's /api still uses src/api/client.
export interface DoorPad {
  readonly available: boolean;
  unlock(device: string): Promise<'done' | 'cancelled' | 'paused' | 'door_failed' | 'house_silent'>;
  showCameras(): Promise<'done' | 'cancelled' | 'paused' | 'house_silent'>;
}

export const browserPad: DoorPad = {
  available: false,
  unlock: () => Promise.resolve('cancelled'),
  showCameras: () => Promise.resolve('cancelled'),
};

export type Setting = { on: boolean; brightness?: number; speed?: number };
export type Device = {
  name: string;
  label?: string;
  room?: string;
  kind: string;
  state: string | Setting | { fahrenheit: number };
  alert?: 'jammed' | 'not_locking';
  needs_a_look?: ('lock_failed' | 'not_locked_for_too_long')[];
  bolt?: 'may_not_hold_door';
};

export interface Camera {
  name: string;
  label: string;
  room?: string;
  needs_pin: boolean;
  moved_at: string | null;
}

// A missing or malformed privacy flag must not start an image request.
export function needsPin(camera: Partial<Camera>) {
  return camera.needs_pin !== false;
}

export interface Snapshot {
  house: 'connected' | 'silent';
  since: string | null;
  rooms: string[];
  devices: Device[];
  cameras: Camera[];
}

export type Send = (path: string, init: RequestInit) => Promise<Response>;
type Order = { pending: boolean; problem?: string };
type View = Snapshot & { orders: Partial<Record<string, Order>> };

export function label(device: Pick<Device, 'name' | 'label'>) {
  const words = device.name.replaceAll(/[-_]/g, ' ');
  return device.label || words.charAt(0).toUpperCase() + words.slice(1);
}

export function picturePath(camera: Pick<Camera, 'name'>, at: number) {
  return '/house/cameras/' + encodeURIComponent(camera.name) + '/still.jpg?t=' + String(at);
}

const quietMs = 40_000;
const noAnswer = 'No answer. Check before trying again.';
const empty: View = { house: 'silent', since: null, rooms: [], devices: [], cameras: [], orders: {} };

// EventSource hides comment heartbeats. Read complete lines including comments, even
// when a UTF-8 character, CRLF or a single event is split between network reads.
async function listen(response: Response, heard: () => void, event: (name: string, data: string) => void) {
  if (!response.ok || !response.body || !response.headers.get('content-type')?.startsWith('text/event-stream')) {
    throw new Error('Missing house stream');
  }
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

export function createHouse(send: Send = (path, init) => globalThis.fetch(path, init)) {
  let view = empty;
  const listeners = new Set<() => void>();
  let connection: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let retry: ReturnType<typeof setTimeout>;
  let lastLine = 0;
  const jobs = new Map<string, AbortController>();

  function publish(next: View) {
    view = next;
    for (const callback of listeners) callback();
  }

  function forget(since: string | null) {
    for (const job of jobs.values()) job.abort();
    jobs.clear();
    // Keep only labels for the cards. In particular drop alerts, bolt and movement.
    publish({
      ...empty, rooms: view.rooms, since: since ?? view.since ?? new Date().toISOString(),
      devices: view.devices.map(({ name, kind, room, label }) => ({
        name, kind, ...(room && { room }), ...(label && { label }), state: 'unknown',
      })),
      cameras: view.cameras.map(camera => ({ ...camera, moved_at: null })),
    });
  }

  function receive(name: string, data: string) {
    if (name === 'all') {
      const all = JSON.parse(data) as Snapshot;
      if (all.house === 'connected') publish({ ...all, orders: view.orders });
      else {
        view = { ...all, orders: {} };
        forget(all.since);
      }
    } else if (name === 'house') {
      // Even 'connected' must wait for a fresh all. Never revive old readings.
      const status = JSON.parse(data) as Pick<Snapshot, 'since'>;
      forget(status.since);
    } else if (view.house === 'connected') {
      if (name === 'device') {
        const device = JSON.parse(data) as Device;
        publish({ ...view, devices: view.devices.map(d => d.name === device.name ? device : d) });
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
    forget(null);
    retry = setTimeout(connect, 2500);
  }

  function checkTime() {
    if (connection && Date.now() - lastLine >= quietMs) lost(connection);
  }

  function connect() {
    const current = new AbortController();
    connection = current;
    function heartbeat() {
      lastLine = Date.now();
      clearTimeout(timer);
      timer = setTimeout(() => { lost(current); }, quietMs);
    }
    heartbeat();
    void send('/house/changes', { signal: current.signal, cache: 'no-store' })
      .then(response => listen(response, () => {
        checkTime();
        if (connection === current) heartbeat();
      }, (name, data) => {
        if (connection === current) receive(name, data);
      }))
      .then(() => { lost(current); }, () => { lost(current); });
  }

  // A 204 ends the wait. Only the stream changes what the switch or lock says.
  async function order(name: string, state: Setting | 'locked') {
    checkTime();
    const device = view.devices.find(d => d.name === name);
    if (view.house !== 'connected' || !device || device.state === 'unknown' || jobs.has(name)) return;
    if (state !== 'locked' && typeof state.on !== 'boolean') return;
    const job = new AbortController();
    jobs.set(name, job);
    publish({ ...view, orders: { ...view.orders, [name]: { pending: true } } });
    const timeout = setTimeout(() => { job.abort(); }, 45_000);
    let answer: Order = { pending: false };
    try {
      const response = await send('/house/devices/' + encodeURIComponent(name), {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state }), signal: job.signal,
      });
      if (response.status !== 204) {
        const { error } = await response.json() as { error: { code: string; message: string } };
        if (error.code === 'house_silent') forget(null);
        answer = { pending: false, problem: error.message || noAnswer };
      }
    } catch {
      answer = { pending: false, problem: noAnswer };
    } finally {
      clearTimeout(timeout);
      if (jobs.get(name) === job) {
        jobs.delete(name);
        publish({ ...view, orders: { ...view.orders, [name]: answer } });
      }
    }
  }

  return {
    read: () => view,
    order,
    subscribe: (callback: () => void) => {
      listeners.add(callback);
      return () => { listeners.delete(callback); };
    },
    start() {
      connect();
      if (typeof window !== 'undefined') {
        window.addEventListener('pageshow', checkTime);
        document.addEventListener('visibilitychange', checkTime);
      }
      return () => {
        if (typeof window !== 'undefined') {
          window.removeEventListener('pageshow', checkTime);
          document.removeEventListener('visibilitychange', checkTime);
        }
        clearTimeout(timer);
        clearTimeout(retry);
        connection?.abort();
        connection = undefined;
        forget(null);
      };
    },
  };
}

export type House = ReturnType<typeof createHouse>;
