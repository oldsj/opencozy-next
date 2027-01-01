import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import type { Device, Entry, Send } from '../house/client';
import { HomeSource, LocalHome } from '../local-home';
import type { DisplaySession } from '../offline/saved';
import { WallView, type WallPage } from './wall-view';

const page: WallPage = { id: 'p1', name: 'Hall', cards: [
  { kind: 'house', houseCardId: 'whelkcard001', size: 'half' }, { kind: 'house', houseCardId: 'hatchcard001', size: 'half' },
] };
const session: DisplaySession = { household: { id: 'f1', name: 'Maple House', timeZone: 'America/New_York', version: 1 }, scopes: ['home'], pages: [page] };
const lamp: Device = { name: 'whelk', label: 'Reading lamp', kind: 'light', state: { on: false } };
const hatch: Device = { name: 'hatch', label: 'Hatch', kind: 'door', state: 'closed' };
const lampCard: Entry = { id: 'whelkcard001', is: 'device', name: 'whelk' };
const hatchCard: Entry = { id: 'hatchcard001', is: 'device', name: 'hatch' };
const gone = /isn’t available here/;

afterEach(() => { vi.useRealTimers(); });

it('shows a house card only as what the house says it is, and otherwise one calm text', async () => {
  vi.useFakeTimers();
  let stream: ReadableStreamDefaultController<Uint8Array> | undefined;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  let home = false;
  const orders: [string, unknown][] = [];
  const send: Send = (path, init) => {
    if (path !== '/house/changes') {
      orders.push([path, init.body]);
      return Promise.resolve(new Response(null, { status: 204, headers: { 'X-OpenCozy-House': '1' } }));
    }
    return home ? Promise.resolve(new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })) : Promise.reject(new Error('Away'));
  };
  const wait = (ms: number) => act(async () => { await vi.advanceTimersByTimeAsync(ms); await vi.dynamicImportSettled(); });
  async function hear(devices: Device[], catalog: Entry[], house = 'connected') {
    stream?.enqueue(new TextEncoder().encode('event: all\ndata: ' + JSON.stringify({ house, since: null, rooms: [], cameras: [], devices, catalog }) + '\n\n'));
    await wait(1);
  }
  render(<HomeSource value={{ send }}><LocalHome enabled>
    <WallView session={session} page={page} atHome={false} at={0} day={() => null} />
  </LocalHome></HomeSource>);

  await wait(1);
  expect(screen.getAllByText('Can’t reach the house.')).toHaveLength(2);
  home = true;
  await wait(2500);
  // Silent, so nobody can say that a card is gone.
  await hear([], [], 'silent');
  expect(screen.getAllByText('Can’t reach the house.')).toHaveLength(2);

  await hear([lamp, hatch], [lampCard]);
  expect(screen.getByRole('button', { name: /Reading lamp/ })).toBeEnabled();
  expect(screen.getAllByText(gone)).toHaveLength(1);

  // A lock has the lamp's name now, with a card of its own. The sensor's card is that whole door.
  const bolt: Device = { name: 'whelk', label: 'Hatch lock', kind: 'lock', state: 'unlocked', door: 'hatch' };
  await hear([bolt, hatch], [{ ...lampCard, id: 'boltcard0001' }, hatchCard]);
  expect(screen.getAllByText(gone)).toHaveLength(1);
  expect(screen.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Lock' }));
  await wait(1);
  expect(orders).toEqual([['/house/devices/whelk', JSON.stringify({ state: 'locked' })]]);

  await hear([bolt, hatch], []);
  expect(screen.getAllByText(gone)).toHaveLength(2);
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  // Another kind under a known name, before any new list: not even for a moment.
  await hear([lamp, hatch], [lampCard, hatchCard]);
  stream?.enqueue(new TextEncoder().encode('event: device\ndata: ' + JSON.stringify(bolt) + '\n\n'));
  await wait(1);
  expect(screen.queryByText('Hatch lock')).toBeNull();
  expect(screen.queryByRole('button', { name: 'Lock' })).toBeNull();
  expect(orders).toHaveLength(1);
});

it('never asks for or shows private plans without the same parent on the display, page and house', async () => {
  vi.useFakeTimers();
  const personal: WallPage = { ...page, mine: true, cards: [
    { kind: 'tasks', size: 'full' }, { kind: 'hours', size: 'full' }, { kind: 'training', size: 'full' },
  ] };
  const asked: string[] = [];
  const send: Send = path => {
    if (path === '/house/changes') {
      const all = { house: 'connected', plans_owner: 'one', rooms: [], cameras: [], devices: [], catalog: [] };
      const stream = new ReadableStream<Uint8Array>({
        start(controller) { controller.enqueue(new TextEncoder().encode('event: all\ndata: ' + JSON.stringify(all) + '\n\n')); },
      });
      return Promise.resolve(new Response(stream, { headers: { 'Content-Type': 'text/event-stream' } }));
    }
    asked.push(path);
    return Promise.resolve(Response.json({
      status: 'ready', last_ok: new Date().toISOString(), age_seconds: 0, stale: false,
      data: { start: 'week', overdue: [], today: [], more: 0, projects: [{ name: 'Private project', minutes: 90, goal_hours: 2 }] },
    }, { headers: { 'X-OpenCozy-House': '1' } }));
  };
  const wall = (ownerId?: string, mine = true) => {
    const shown = { ...personal, mine };
    const pairing = { ...session, pages: [shown], ...(ownerId && { ownerId }) };
    return <HomeSource value={{ send, training: 'Private training' }}><LocalHome enabled>
      <WallView session={pairing} page={shown} atHome={false} at={0} day={() => null} />
    </LocalHome></HomeSource>;
  };
  const settle = () => act(async () => {
    await vi.advanceTimersByTimeAsync(10);
    await vi.dynamicImportSettled();
  });
  const { rerender } = render(wall());
  await settle();
  rerender(wall('two'));
  await settle();
  rerender(wall('one', false));
  await settle();
  expect(asked).toEqual([]);
  expect(screen.queryAllByText(/^Private /)).toHaveLength(0);

  rerender(wall('one'));
  await settle();
  expect(asked).toEqual(['/house/plans']);
  expect(screen.getAllByText(/^Private /)).toHaveLength(2);
  rerender(wall());
  expect(screen.queryAllByText(/^Private /)).toHaveLength(0);
  await act(async () => { await vi.advanceTimersByTimeAsync(31_000); });
  expect(asked).toHaveLength(1);
});
