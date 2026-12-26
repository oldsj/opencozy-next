import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';

import type { Today } from '../api/client';
import { DisplayRewards } from './display-rewards';

vi.mock('../offline/on-device', () => ({ useOffline: () => false, usePoll: () => false }));

const child = { id: '0195f2d4-0000-7000-8000-000000000001', name: 'Robin', color: 'sage', points: 90 };
const today = { householdDay: '2026-03-09', serverTime: '2026-03-09T12:00:00Z', children: [{ child, groups: [] }] } as unknown as Today;
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeAll(() => {
  // jsdom has <dialog> but not its modal methods.
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    this.setAttribute('open', '');
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    this.removeAttribute('open');
  };
});
afterEach(() => {
  vi.unstubAllGlobals();
  sessionStorage.clear();
});

/** The child's page with one reward. `answer` decides each request to buy it, `sent` has their keys and bodies. */
function page(answer: (nth: number) => Response | Promise<Response>) {
  const reward = { id: '0195f2d4-0000-7000-8000-000000000002', title: 'A game', cost: 10, kind: 'item', available: true, version: 1 };
  const sent: { key: string | null; cost: unknown }[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    if (request.method === 'GET') return json(200, { rewards: [reward] });
    const { expectedCost } = (await request.json()) as { expectedCost?: number };
    sent.push({ key: request.headers.get('Idempotency-Key'), cost: expectedCost });
    return answer(sent.length);
  });
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={queryClient}>
      <DisplayRewards today={today} todayKey={['display', 'today']} childId={child.id} />
    </QueryClientProvider>,
  );
  const click = async (name: string | RegExp) => userEvent.click(await screen.findByRole('button', { name }));
  const costs = async (cost: number) => {
    reward.cost = cost;
    await queryClient.invalidateQueries();
  };
  return { sent, click, costs };
}

it('sends the same request until it has an answer, however often the sheet is closed', async () => {
  let lose = () => {};
  const lost = new Promise<Response>((_, fail) => { lose = () => { fail(new TypeError('Failed to fetch')); }; });
  const { sent, click, costs } = page((nth) =>
    nth === 1 ? lost : nth === 2 ? json(502, {}) : nth === 3 ? json(401, { error: { code: 'unauthorized', message: 'Sign in.' } }) : nth === 4 ? json(200, {}) : json(201, { id: child.id, status: 'pending' }));

  // Closed while it is on its way.
  await click(/A game/);
  await click('Ask for it');
  await click('Not now');
  lose();
  await click(/A game/);
  await waitFor(() => { expect(screen.getByRole('button', { name: 'Ask for it' })).toBeEnabled(); });
  await click('Ask for it');
  // Closed after an error, and closed once more.
  await screen.findByText('Couldn’t send that. Try again.');
  await click('Not now');
  await click(/A game/);
  await click('Not now');
  // It may have been bought at the old price, so what is sent stays the same, and the sheet says so.
  await costs(20);
  await click(/A game.*20/);
  expect(screen.getByText(/This uses 10 of Robin’s 90 points/)).toBeInTheDocument();
  for (let tries = 0; tries < 2; tries++) { // no session, then a 200 that is no purchase
    await click('Ask for it');
    await screen.findByText('Couldn’t send that. Try again.');
  }
  await click('Ask for it');
  await screen.findByText('Asked for A game');
  expect(sent).toEqual(Array(5).fill({ key: sent[0]?.key, cost: 10 }));

  // Answered: the next one is a new one.
  await click(/A game/);
  expect(screen.getByText(/This uses 20 of Robin’s 90 points/)).toBeInTheDocument();
  await click('Ask for it');
  await waitFor(() => { expect(sent).toHaveLength(6); });
  expect(sent[5]?.key).not.toBe(sent[0]?.key);
  expect(sent[5]?.cost).toBe(20);
});

it('shows a new price and asks again before it spends it', async () => {
  let raise = async () => {};
  const { sent, click, costs } = page(async (nth) => {
    if (nth > 1) return json(201, { id: child.id, status: 'pending' });
    await raise();
    return json(409, { error: { code: 'price_changed', message: 'This costs something else now.' } });
  });
  raise = () => costs(45);
  await click(/A game/);
  await click('Ask for it');
  await screen.findByText('The price has changed. Do you still want it?');
  expect(screen.getByText(/This uses 45 of Robin’s 90 points/)).toBeInTheDocument();
  expect(sent).toHaveLength(1);
  await click('Ask for it');
  await screen.findByText('Asked for A game');
  expect(sent.map((one) => one.cost)).toEqual([10, 45]);
  expect(sent[1]?.key).not.toBe(sent[0]?.key);
});
