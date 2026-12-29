import { afterEach, expect, it, vi } from 'vitest';
import { createHouse, type Snapshot } from './client';

const all: Snapshot = {
  house: 'connected', since: null, rooms: ['Deck'],
  devices: [{ name: 'gull-fan', kind: 'fan', room: 'Deck', state: { on: false } }],
  cameras: [{ name: 'pond', label: 'Pond', moved_at: '2026-12-29T21:16:00Z', needs_pin: false }],
};

async function open() {
  vi.useFakeTimers();
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      write = line => { controller.enqueue(new TextEncoder().encode(line)); };
    },
  });
  const house = createHouse((path, init) => {
    if (path === '/house/changes') return Promise.resolve(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }));
    expect(init.method).toBe('PATCH');
    return Promise.resolve(Response.json({ error: { code: 'device_failed', message: 'The fan didn’t start.' } }, { status: 502 }));
  });
  stop = house.start();
  write('event: all\r\ndata: ' + JSON.stringify(all) + '\r\n\r\n');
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
