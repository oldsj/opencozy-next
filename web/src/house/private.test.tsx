import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';

import { createAppRouter } from '../router';
import { HomeSource } from '../local-home';
import type { Send, Snapshot } from './client';

const answers: Record<string, unknown> = {
  '/api/auth/me': { adult: { id: 'a1', name: 'Olive', email: 'olive@example.test' }, household: { id: 'f1', name: 'Maple House', timeZone: 'America/New_York' } },
  '/api/children': { items: [] },
  '/api/inbox': { items: [], tvs: { serverTime: '2026-12-25T12:00:00Z', tvs: [], children: [] } },
  '/api/displays': [],
  '/api/views': { views: [] },
};
const house: Snapshot = {
  house: 'connected', since: null, rooms: ['Crow’s nest'],
  devices: [{ name: 'whelk-lamp', label: 'Reading lamp', room: 'Crow’s nest', kind: 'light', state: { on: false, brightness: 37 } }],
  cameras: [{ name: 'limpet-cam', label: 'Slipway', needs_pin: false, moved_at: null }],
  catalog: [{ id: 'k3f9x0q2m7ab', is: 'device', name: 'whelk-lamp' }, { id: 'v6h2n9d3ys7u', is: 'room', name: 'Crow’s nest' },
    { id: 'p81zr5t0cwe4', is: 'camera', name: 'limpet-cam' }, { id: 'b0m4j8g1kx5o', is: 'group', label: 'Night lights', devices: ['whelk-lamp'] }],
};

afterEach(() => { vi.unstubAllGlobals(); });

it('tells our own server only the ID of a house card, never what it stands for', async () => {
  const told: string[] = [];
  vi.stubGlobal('scrollTo', () => undefined);
  vi.stubGlobal('ResizeObserver', class { observe() { /* no layout here */ } disconnect() { /* nor an end to it */ } });
  HTMLDialogElement.prototype.showModal = function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close = function (this: HTMLDialogElement) { this.open = false; };
  vi.stubGlobal('fetch', async (req: Request) => {
    const { pathname, href } = new URL(req.url);
    const body = await req.text();
    told.push([req.method, href, JSON.stringify([...req.headers]), body].join(' '));
    if (pathname in answers && req.method === 'GET') return Response.json(answers[pathname]);
    return Response.json({ error: { code: 'not_found', message: 'Not here.' } }, { status: 404 });
  });
  const ordered: string[] = [];
  const send: Send = (path) => {
    if (path !== '/house/changes') {
      ordered.push(path);
      return Promise.resolve(Response.json({ error: { code: 'device_failed', message: 'The Reading lamp didn’t answer.' } }, { status: 502, headers: { 'X-OpenCozy-House': '1' } }));
    }
    return Promise.resolve(new Response(new ReadableStream<Uint8Array>({
      start(controller) { controller.enqueue(new TextEncoder().encode('event: all\ndata: ' + JSON.stringify(house) + '\n\n')); },
    }), { headers: { 'Content-Type': 'text/event-stream' } }));
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const router = createAppRouter(queryClient, createMemoryHistory({ initialEntries: ['/home'] }));
  render(<HomeSource value={{ send, loadPicture: () => Promise.reject(new Error('No picture')) }}>
    <QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>
  </HomeSource>);
  fireEvent.click(await screen.findByRole('button', { name: /^Reading lamp/ }, { timeout: 5000 }));
  await waitFor(() => { expect(ordered).toEqual(['/house/devices/whelk-lamp']); });

  await router.navigate({ to: '/views' });
  const [add] = await screen.findAllByRole('button', { name: 'Add a view' });
  if (!add) throw new Error('No button');
  fireEvent.click(add);
  fireEvent.change(await screen.findByLabelText('Name'), { target: { value: 'Evening' } });
  for (const name of ['Add Reading lamp · Crow’s nest', 'Add Crow’s nest', 'Add Slipway · Camera', 'Add Night lights']) {
    fireEvent.click(screen.getByRole('button', { name }));
  }
  fireEvent.click(screen.getByRole('button', { name: 'Add view' }));
  await waitFor(() => { expect(told.some(line => line.startsWith('POST'))).toBe(true); });

  // The random key of a request can have any two digits in it, also those of the brightness.
  const sent = told.join('\n').replaceAll(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, 'random');
  for (const { id } of house.catalog) expect(sent).toContain(id);
  expect(sent).not.toMatch(/whelk|limpet|Reading lamp|nest|Slipway|Night lights|"light"|brightness|37/);
});
