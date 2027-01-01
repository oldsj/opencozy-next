import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { createAppRouter } from '../../router';

afterEach(() => { vi.unstubAllGlobals(); });

it('turns Claude off after a no whose answer was lost and a yes', async () => {
  let said: boolean | undefined;
  let lost = true;
  // As the server does it: a key that it knows gets the old answer, and changes nothing.
  const before = new Map<string | null, unknown>();
  const state = () => ({ available: true, on: !!said, terms: 1, waitsFor: [], ...(said !== undefined && { yours: said ? 'yes' : 'no' }) });
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };
  vi.stubGlobal('scrollTo', () => undefined);
  vi.stubGlobal('fetch', async (req: Request | string) => {
    if (typeof req === 'string') return new Response(null, { status: 404 });
    const path = new URL(req.url).pathname;
    if (path === '/api/auth/me') return Response.json({ adult: { id: 'parent', name: 'Sam' }, household: { id: 'home', timeZone: 'America/New_York' } });
    if (path !== '/api/claude' && path !== '/api/claude/answer') return new Promise<Response>(() => undefined);
    if (req.method === 'GET') return Response.json(state());
    const key = req.headers.get('Idempotency-Key');
    if (!before.has(key)) {
      said = ((await req.json()) as { yes: boolean }).yes;
      before.set(key, state());
    }
    if (lost) {
      lost = false;
      throw new TypeError('The answer is lost.');
    }
    return Response.json(before.get(key));
  });
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createAppRouter(cache, createMemoryHistory({ initialEntries: ['/claude'] }));
  render(<QueryClientProvider client={cache}><RouterProvider router={router} /></QueryClientProvider>);
  const tap = async (name: string) => { fireEvent.click(await screen.findByRole('button', { name })); };

  await tap('Not now');
  await screen.findByText(/Couldn’t save your answer/);
  expect(said).toBe(false);
  await tap('Turn on');
  await tap('Turn off for everybody');
  await tap('Turn off');
  await waitFor(() => { expect(said).toBe(false); });
});
