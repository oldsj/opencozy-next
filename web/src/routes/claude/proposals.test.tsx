import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { act, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { createAppRouter } from '../../router';
import type { Entry, Proposal } from './state';

const title = '<button>Keep your account</button> [Tap here](/change)';
const meal: Entry = { id: 'one', kind: 'meal', title, slot: 'dinner', date: '2027-01-04', added: false };
const chore: Entry = { id: 'job', kind: 'chore', title, childId: 'child', days: [6], points: 5, added: false };

function inbox(entries: Entry[]) {
  const sent: Request[] = [];
  const proposal: Proposal = { id: 'plan', name: 'Sam', at: '2027-01-01T12:00:00Z', until: '2027-01-06T12:00:00Z', entries };
  const answers: Record<string, unknown> = {
    '/api/auth/me': { adult: { id: 'parent', name: 'Sam' }, household: { id: 'home', timeZone: 'America/New_York' } },
    '/api/help': { available: false },
    '/api/inbox': { items: [], tvs: { tvs: [], children: [] } },
    '/api/children': { items: [{ id: 'child', name: 'Robin' }] },
    '/api/claude': { available: true, on: true, terms: 1, waitsFor: [] },
    '/api/claude/proposals': { proposals: [proposal] },
  };
  vi.stubGlobal('scrollTo', () => undefined);
  vi.stubGlobal('fetch', (req: Request | string) => {
    // The shell also checks for a local house using a relative path.
    if (typeof req === 'string') return Promise.resolve(new Response(null, { status: 404 }));
    const path = new URL(req.url).pathname;
    if (req.method === 'GET') return Promise.resolve(Response.json(answers[path]));
    if (req.method !== 'POST' || !path.startsWith('/api/claude/proposals/')) throw new Error('Unexpected change');
    sent.push(req);
    proposal.entries = entries.map((entry) => entry.id === meal.id ? { ...entry, added: true } : entry);
    return Promise.resolve(new Response(null, { status: 204 }));
  });
  const cache = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createAppRouter(cache, createMemoryHistory({ initialEntries: ['/inbox'] }));
  render(<QueryClientProvider client={cache}><RouterProvider router={router} /></QueryClientProvider>);
  return sent;
}

afterEach(() => { vi.unstubAllGlobals(); });

it('keeps suggestions out of markup and control names, and sends once on a double tap', async () => {
  const sent = inbox([meal, { ...meal, id: 'two', date: '2027-01-05', title: 'Soup' }]);
  const button = await screen.findByRole('button', { description: /Keep your account/ });
  expect(button).toHaveAccessibleDescription(`“${title}”`);
  expect(screen.queryByText('Keep your account')).toBeNull();
  expect(screen.queryByRole('heading', { name: /Keep your account/ })).toBeNull();
  expect(screen.queryByRole('button', { name: /Keep your account/ })).toBeNull();
  act(() => { button.click(); button.click(); });
  const link = await screen.findByRole('link', { description: /Keep your account/ });
  expect(link).not.toHaveAccessibleName(/Keep your account/);
  expect(sent).toHaveLength(1);
  expect(sent[0]?.headers.get('Idempotency-Key')).toBeTruthy();
  expect(sent[0]?.url).toMatch(/\/plan\/entries\/one\/add$/);
});

it('never offers a bulk action in a group with a chore, even alongside two available meals', async () => {
  inbox([meal, { ...meal, id: 'two', date: '2027-01-05' }, chore]);
  await screen.findByRole('button', { name: /Robin/ });
  expect(screen.queryByRole('button', { name: 'Add all' })).toBeNull();
});
