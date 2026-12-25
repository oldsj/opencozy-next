import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { createAppRouter } from './router';

const family = /Olive|Robin|Maple House/;
const answers: Record<string, unknown> = {
  '/api/auth/me': { adult: { id: 'a1', name: 'Olive', email: 'olive@example.test' }, household: { id: 'h1', name: 'Maple House', timeZone: 'America/New_York' } },
  '/api/children': { items: [{ id: 'c1', name: 'Robin', color: 'sky', archived: false, version: 1 }] },
  '/api/inbox': { items: [], tvs: { serverTime: '2026-12-25T12:00:00Z', tvs: [], children: [] } },
};

let signedIn: boolean;
let asked: string[];

beforeEach(() => {
  signedIn = true;
  asked = [];
  vi.useFakeTimers({ shouldAdvanceTime: true });
  vi.stubGlobal('scrollTo', () => undefined);
  vi.stubGlobal('fetch', (req: Request) => {
    const { pathname } = new URL(req.url);
    asked.push(pathname);
    if (!signedIn) return Promise.resolve(Response.json({ error: { code: 'unauthorized', message: 'Sign in first.' } }, { status: 401 }));
    if (pathname !== '/api/auth/logout') return Promise.resolve(Response.json(answers[pathname]));
    signedIn = false;
    return Promise.resolve(new Response(null, { status: 204 }));
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const signOut = () => userEvent.setup({ advanceTimers: vi.advanceTimersByTime }).click(screen.getByRole('button', { name: 'Sign out' }));
const endElsewhere = async () => {
  signedIn = false;
  await vi.advanceTimersByTimeAsync(20_000); // the inbox asks again, and hears 401
};

it.each([
  ['signing out', signOut, '/login'],
  ['a session that ended elsewhere', endElsewhere, '/login?ended=true&next=%2Fchildren'],
])('%s leaves nothing of the family on the screen or in memory, and asks nothing more', async (_, leave, address) => {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createAppRouter(queryClient, createMemoryHistory({ initialEntries: ['/children'] }));
  render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
  await screen.findByText('Robin');
  expect(screen.getByText('Olive')).toBeInTheDocument();

  await leave();
  await screen.findByRole('button', { name: 'Sign in with Google' });
  expect(router.latestLocation.href).toBe(address);
  expect(document.body).not.toHaveTextContent(family);
  expect(screen.queryByRole('navigation')).not.toBeInTheDocument();

  const before = asked.length;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(asked.slice(before)).toEqual([]);
  expect(queryClient.getQueryCache().getAll().map((q) => [q.queryKey, q.state.data])).toEqual([[['get', '/auth/me'], null]]);
  expect(queryClient.getMutationCache().getAll()).toEqual([]);
});
