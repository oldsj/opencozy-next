// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { inventory } from './catalog';
import { browserPad, type DoorPad, type Send } from './client';
import { HouseCard } from './Home';
import { HomeSource, LocalHome, useLocalHome } from '../local-home';

function Cards() {
  const local = useLocalHome();
  return local && inventory(local.view).map(item => <HouseCard key={item.key} item={item} />);
}

function mount(pad: DoorPad) {
  vi.useFakeTimers();
  let stream!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({ start(controller) { stream = controller; } });
  const send = vi.fn<Send>(path => Promise.resolve(path === '/house/changes'
    ? new Response(body, { headers: { 'Content-Type': 'text/event-stream' } })
    : new Response(null, { status: 204, headers: { 'X-OpenCozy-House': '1' } })));
  const page = (padFor?: string) => <HomeSource value={{ pad, padFor, send }}>
    <LocalHome enabled><Cards /></LocalHome>
  </HomeSource>;
  const { rerender } = render(page());
  return {
    send,
    padFor: (name?: string) => { rerender(page(name)); },
    async report(lock: string, alarm: string) {
      const snapshot = {
        house: 'connected', since: null, rooms: [], cameras: [],
        devices: [
          { name: 'door', kind: 'door', room: 'Hall', state: 'closed' },
          { name: 'bolt', kind: 'lock', room: 'Hall', state: lock, door: 'door' },
          { name: 'garage', kind: 'garage', state: 'closed' },
          { name: 'alarm', kind: 'alarm', state: alarm },
        ],
      };
      await act(async () => { await vi.advanceTimersByTimeAsync(0); await vi.dynamicImportSettled(); });
      stream.enqueue(new TextEncoder().encode('event: all\ndata: ' + JSON.stringify(snapshot) + '\n\n'));
      await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    },
  };
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

it('offers only the agent’s Lock action in a plain browser', async () => {
  const cards = mount(browserPad);
  await cards.report('locked', 'off');
  expect(screen.getAllByRole('heading')).toHaveLength(3);
  expect(screen.queryAllByRole('button')).toHaveLength(0);
  await cards.report('unlocked', 'ringing');
  expect(screen.getAllByRole('button')).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: 'Lock' }));
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  expect(cards.send).toHaveBeenCalledWith('/house/devices/bolt', expect.objectContaining({
    method: 'PATCH', body: JSON.stringify({ state: 'locked' }),
  }));
});

it('lets a ringing alarm interrupt Turn on, then retries only after the pad has closed', async () => {
  const alarmOn = vi.fn(() => new Promise<never>(() => {}));
  let late!: (result: 'device_failed') => void;
  const alarmOff = vi.fn<DoorPad['alarmOff']>()
    .mockImplementationOnce(() => new Promise(resolve => { late = resolve; }))
    .mockImplementation(() => new Promise<never>(() => {}));
  const cards = mount({ ...browserPad, available: true, alarmOn, alarmOff });
  await cards.report('locked', 'off');
  expect(screen.getAllByRole('button')).toHaveLength(3);
  fireEvent.click(screen.getByRole('button', { name: 'Turn on' }));
  expect(alarmOn).toHaveBeenCalledWith('alarm');
  await cards.report('locked', 'ringing');
  const turnOff = () => { fireEvent.click(screen.getByRole('button', { name: 'Turn off' })); };
  turnOff();
  expect(alarmOff).toHaveBeenCalledWith('alarm');
  cards.padFor('alarm');
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull();
  cards.padFor();
  await act(async () => { await vi.advanceTimersByTimeAsync(3000); });
  turnOff();
  expect(alarmOff).toHaveBeenCalledTimes(2);
  await act(async () => { late('device_failed'); await vi.advanceTimersByTimeAsync(1); });
  expect(screen.queryByRole('button', { name: 'Turn off' })).toBeNull();
});

it('keeps Turn off live when ringing returns even if the app missed the pad dismissal', async () => {
  const alarmOff = vi.fn(() => new Promise<never>(() => {}));
  const cards = mount({ ...browserPad, available: true, alarmOff });
  await cards.report('locked', 'ringing');
  const turnOff = () => { fireEvent.click(screen.getByRole('button', { name: 'Turn off' })); };
  turnOff();
  cards.padFor('alarm');
  await cards.report('locked', 'unknown');
  await cards.report('locked', 'ringing');
  turnOff();
  expect(alarmOff).toHaveBeenCalledTimes(2);
  cards.padFor();
  cards.padFor('alarm');
  await cards.report('locked', 'unknown');
  await cards.report('locked', 'ringing');
  cards.padFor();
  turnOff();
  expect(alarmOff).toHaveBeenCalledTimes(3);
});

it.each([false, true])('offers the right unknown bolt controls after three seconds with pad availability %s', async available => {
  const unlock = vi.fn(() => Promise.resolve('cancelled' as const));
  const cards = mount({ ...browserPad, available, unlock });
  await cards.report('unknown', 'off');
  await act(async () => { await vi.advanceTimersByTimeAsync(2998); });
  expect(screen.queryByRole('button', { name: 'Lock' })).toBeNull();
  expect(screen.queryByRole('button', { name: 'Unlock' })).toBeNull();
  await act(async () => { await vi.advanceTimersByTimeAsync(1); });
  const lock = screen.getByRole('button', { name: 'Lock' });
  if (available) {
    fireEvent.click(screen.getByRole('button', { name: 'Unlock' }));
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(unlock).toHaveBeenCalledWith('bolt');
  } else {
    expect(screen.queryByRole('button', { name: 'Unlock' })).toBeNull();
    fireEvent.click(lock);
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(cards.send).toHaveBeenCalledWith('/house/devices/bolt', expect.objectContaining({ method: 'PATCH' }));
  }
});
