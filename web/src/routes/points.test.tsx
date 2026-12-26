import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeAll, expect, it, vi } from 'vitest';

import { PointsPage } from './points';

const childId = '0195f2d4-0000-7000-8000-0000000000c1';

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
});

it('sends points again with the same key when the answer was lost', async () => {
  const sent: { key: string | null; body: unknown }[] = [];
  vi.stubGlobal('fetch', async (request: Request) => {
    if (request.method === 'POST') {
      sent.push({ key: request.headers.get('Idempotency-Key'), body: await request.json() });
      if (sent.length === 1) throw new TypeError('Failed to fetch');
      return Response.json({ id: 'entry-1', kind: 'corrected', title: 'Correction', points: -3 }, { status: 201 });
    }
    return Response.json(request.url.endsWith('/history') ? { balance: 12, entries: [] } : { id: childId, name: 'Robin', color: 'sky', archived: false, version: 1 });
  });
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <PointsPage childId={childId} />
    </QueryClientProvider>,
  );

  await userEvent.click(await screen.findByRole('button', { name: 'Add or take points' }));
  await userEvent.click(screen.getByText('Take away'));
  await userEvent.type(screen.getByLabelText('Points'), '3');
  await userEvent.type(screen.getByLabelText('Reason'), 'Counted twice');
  await userEvent.click(screen.getByRole('button', { name: 'Continue' }));
  await userEvent.click(screen.getByRole('button', { name: 'Take points' }));
  await screen.findByRole('alert');
  await userEvent.click(screen.getByRole('button', { name: 'Take points' }));

  await vi.waitFor(() => { expect(sent).toHaveLength(2); });
  expect(sent[0]).toEqual({ key: expect.any(String) as string, body: { points: -3, reason: 'Counted twice' } });
  expect(sent[1]).toEqual(sent[0]);
});
