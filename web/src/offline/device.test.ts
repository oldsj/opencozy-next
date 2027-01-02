import { onlineManager, QueryClient } from '@tanstack/react-query';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { createDevice, type Device } from './device';
import { keep } from './saved';

// What must hold for points and between families: a held tick counts once, on its own day; a refused
// one isn't lost; nothing passes from one pairing to the next; an error page never ends a pairing.

const maple = { id: 'maple', name: 'Maple House', timeZone: 'America/New_York', version: 1 };
const harbor = { ...maple, id: 'harbor', name: 'Harbor House' };
const tapped = { day: '2026-12-24', itemId: 'cat', title: 'Feed the cat', childName: 'Abby', childId: 'abby' };

const json = (status: number, body: unknown) => Response.json(body, { status });
const wall = (household: typeof maple) => json(200, { household, scopes: ['today'] });
const refuse = (status: number, code: string) => json(status, { error: { code, message: `No: ${code}.` } });
const errorPage = (status: number) => new Response('<h1>Error 1033</h1>', { status, headers: { 'Content-Type': 'text/html' } });

/** What the server answers now; it throws while there is no network. */
let server: { who: () => Response; tick: () => Response };
let sent: { key: string | null; day: string; childId?: string }[];
const none = () => { throw new TypeError('Failed to fetch'); };
const noNetwork = { who: none, tick: none };
const counts = { who: () => wall(maple), tick: () => json(200, { id: 'cat', title: 'Feed the cat', state: 'pending' }) };

const stops: (() => void)[] = [];
/** Opens the page: a new one each time, with only what the browser kept. */
function open(place: 'display' | 'kid' = 'display') {
  const queryClient = new QueryClient();
  const device = createDevice(place, queryClient);
  stops.push(device.start());
  return { device, queryClient };
}
const close = () => { for (const stop of stops.splice(0)) stop(); };
const is = (device: Device, status: string) => vi.waitFor(() => { expect(device.state().status).toBe(status); });
const settled = (device: Device, ticks: number) => vi.waitFor(() => { expect(device.state()).toMatchObject({ ticks: { length: ticks } }); });

beforeEach(() => {
  localStorage.clear();
  sent = [];
  vi.stubGlobal('WebSocket', class { close() { /* never opens */ } });
  vi.stubGlobal('fetch', async (request: Request) => {
    if (request.method === 'GET') return server.who();
    const body = (await request.json()) as { day: string; childId?: string };
    sent.push({ key: request.headers.get('Idempotency-Key'), ...body });
    return server.tick();
  });
});
afterEach(() => {
  close();
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
});

it('celebrates pending and complete on the first local send, never refused, already done or retried ticks', async () => {
  const celebrate = vi.fn();
  const complete = () => json(200, { id: 'cat', state: 'complete' });
  server = counts;
  const { device } = open();
  await is(device, 'online');
  for (const tick of [() => refuse(409, 'already_done'), () => refuse(409, 'too_late'), none]) {
    server = { ...counts, tick };
    device.tick(tapped, celebrate);
    if (tick === none) await vi.waitFor(() => { expect(device.state().held).toBe(true); });
    else await vi.waitFor(() => { expect(device.state().ticks.every((t) => t.refused)).toBe(true); });
  }
  server = { ...counts, tick: complete };
  window.dispatchEvent(new Event('online'));
  await settled(device, 0);
  expect(celebrate).not.toHaveBeenCalled();

  const lastStep = () => json(200, { id: 'morning', pending: true, items: [{ id: 'cat', state: 'pending' }] });
  for (const tick of [counts.tick, lastStep, complete]) {
    server = { ...counts, tick };
    device.tick(tick === lastStep ? { ...tapped, routineId: 'morning' } : tapped, celebrate);
    expect(celebrate).not.toHaveBeenCalled();
    await settled(device, 0);
    expect(celebrate.mock.calls).toEqual([[tick === complete ? 'complete' : 'pending']]);
    celebrate.mockClear();
  }
});

describe('a tick made offline', () => {
  it('is sent with the same key and day after a lost answer and a restart, and then never again', async () => {
    server = { ...counts, tick: none }; // it leaves, and no answer comes back
    const first = open().device;
    await is(first, 'online');
    first.tick(tapped);
    first.tick(tapped); // a second tap on the same row
    await vi.waitFor(() => { expect(first.state().held).toBe(true); });
    close();

    server = noNetwork;
    const second = open().device;
    await is(second, 'offline');
    expect(second.state().ticks).toMatchObject([tapped]);
    close();

    server = counts;
    const third = open().device;
    await vi.waitFor(() => { expect(sent).toHaveLength(2); });
    await settled(third, 0);
    expect(sent[0]?.key).toMatch(/^[0-9a-f-]{36}$/);
    expect(sent[1]).toEqual({ key: sent[0]?.key, day: '2026-12-24', childId: 'abby' });
    close();

    await is(open().device, 'online');
    expect(sent).toHaveLength(2);
  });

  it('that is refused stays until a parent has seen it, and isn’t sent again', async () => {
    server = { ...counts, tick: () => refuse(409, 'too_late') };
    const first = open().device;
    await is(first, 'online');
    first.tick(tapped);
    await vi.waitFor(() => { expect(first.state().ticks).toMatchObject([{ ...tapped, refused: 'No: too_late.' }]); });
    close();

    const second = open().device;
    await is(second, 'online');
    expect(second.state().ticks).toMatchObject([{ refused: 'No: too_late.' }]);
    expect(sent).toHaveLength(1);
    second.seen();
    expect(second.state().ticks).toEqual([]);
  });

  it.each([errorPage(403), errorPage(502), refuse(503, 'unavailable'), refuse(429, 'too_many_requests'), refuse(409, 'not_started')])(
    'is kept when the answer isn’t about it (%#)',
    async (answer) => {
      server = { ...counts, tick: () => answer.clone() };
      const { device } = open();
      await is(device, 'online');
      device.tick(tapped);
      await vi.waitFor(() => { expect(device.state().held).toBe(true); });
      expect(device.state().ticks).toMatchObject([tapped]);
      expect(device.state().ticks[0]?.refused).toBeUndefined();
    },
  );
});

describe('one pairing', () => {
  /** The wall of Maple House with a saved day and a held tick, then restarted. */
  async function restartedWall(then: typeof server) {
    server = { ...counts, tick: none };
    const { device, queryClient } = open();
    await is(device, 'online');
    await queryClient.query({ queryKey: ['display', 'today'], queryFn: () => 'Abby feeds the cat', ...keep });
    device.tick(tapped);
    await vi.waitFor(() => { expect(device.state().held).toBe(true); });
    close();
    expect(JSON.stringify(localStorage)).toContain('Abby feeds the cat');
    server = then;
    return open();
  }
  const today = (queryClient: QueryClient) => queryClient.getQueryData(['display', 'today']);

  it('keeps mixed pages and chores without saving house cards, permissions, tiles or private plans', async () => {
    server = { ...counts, who: () => json(200, {
      household: maple, scopes: ['today', 'home'], ownerId: 'private-parent',
      pages: [{ id: 'p1', name: 'Morning', mine: true, cards: [
        { kind: 'today', size: 'full' }, { kind: 'house', houseCardId: 'opaque', size: 'half' },
        { kind: 'home', size: 'half' }, { kind: 'training', size: 'full' },
        { kind: 'tasks', size: 'full' }, { kind: 'hours', size: 'full' },
      ] }],
    }) };
    const { device, queryClient } = open();
    await is(device, 'online');
    await queryClient.query({ queryKey: ['display', 'home'], queryFn: () => 'Deck light', ...keep });
    await queryClient.query({ queryKey: ['house', 'gate'], queryFn: () => 'Camera', ...keep });
    await queryClient.query({ queryKey: ['display', 'today'], queryFn: () => 'Feed the cat', ...keep });
    expect(queryClient.getQueryData(['display', 'session'])).toMatchObject({ scopes: ['today', 'home'] });
    close();
    expect(JSON.stringify(localStorage)).not.toMatch(/houseCardId|opaque|home|training|Deck light|gate|Camera|private-parent|mine|tasks|hours/);
    server = noNetwork;
    const next = open();
    await is(next.device, 'offline');
    expect(today(next.queryClient)).toBe('Feed the cat');
    expect(next.queryClient.getQueryData(['display', 'session'])).toMatchObject({
      scopes: ['today'], pages: [{ id: 'p1', name: 'Morning', cards: [{ kind: 'today', size: 'full' }] }],
    });
  });

  it('keeps its day and ticks through a lost network and error pages, also a 401 or 403 that isn’t OpenCozy’s', async () => {
    for (const who of [none, () => errorPage(401), () => errorPage(403), () => errorPage(502)]) {
      const { device, queryClient } = await restartedWall({ ...counts, who });
      await is(device, 'offline');
      expect(device.state()).toMatchObject({ who: { household: { id: 'maple' } }, ticks: [tapped] });
      expect(today(queryClient)).toBe('Abby feeds the cat');
      close();
      localStorage.clear();
    }
    expect(sent.length).toBe(4); // only the four that got no answer
  });

  it.each([
    ['unpaired', { ...counts, who: () => refuse(401, 'unauthorized') }, 'ended'],
    ['a parent’s browser now', { ...counts, who: () => refuse(403, 'forbidden') }, 'ended'],
    ['another household’s', { ...counts, who: () => wall(harbor) }, 'online'],
  ])('deletes everything once the display is %s, and sends nothing', async (_, then, status) => {
    const { device, queryClient } = await restartedWall(then);
    await is(device, status);
    expect(device.state().ticks).toEqual([]);
    expect(today(queryClient)).toBeUndefined();
    expect(JSON.stringify(localStorage)).not.toMatch(/maple|cat/);
    expect(sent).toHaveLength(1);
  });

  it('deletes everything when the display is paired again, also with the same household', async () => {
    const { device } = await restartedWall(noNetwork);
    await is(device, 'offline');
    server = counts;
    device.paired();
    await is(device, 'online');
    expect(JSON.stringify(localStorage)).not.toContain('cat');
    expect(sent).toHaveLength(1);
  });

  it('on a child’s device, keeps the ticks when the day’s session runs out, for that child only', async () => {
    const session = (id: string) => ({ ...counts, who: () => json(200, { household: maple, child: { id, name: id, color: 'sky' }, expiresAt: '' }) });
    const over = { ...counts, who: () => refuse(401, 'unauthorized') };
    for (const [next, sends] of [['ezra', 0], ['abby', 1]] as const) {
      server = { ...session('abby'), tick: none };
      const first = open('kid').device;
      await is(first, 'online');
      first.tick(tapped);
      await vi.waitFor(() => { expect(first.state().held).toBe(true); });
      server = over;
      window.dispatchEvent(new Event('online')); // it asks again
      await is(first, 'ended');
      close();
      sent = [];
      server = session(next);
      const second = open('kid').device;
      await is(second, 'online');
      await settled(second, 0);
      expect(sent).toHaveLength(sends);
      close();
      localStorage.clear();
    }
  });
});
