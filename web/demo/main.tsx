// The click-through: the real screens with a made-up family and no server (`pnpm build:demo`).
// Its own page and build, so nothing here can reach the app's (`make demo` checks that).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createBrowserHistory, RouterProvider } from '@tanstack/react-router';
import { Bell, CircleEllipsis } from 'lucide-react';
import { StrictMode, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';

import { List, ListRow, PageHeader, ProfileAvatar, Button } from '@app/design';

import { storage } from '../src/offline/saved';
import { createAppRouter } from '../src/router';
import { InboxPage } from '../src/routes/inbox';
import { ManageLayout } from '../src/shell';
import { browser } from '../src/signin';
import { demoFetch, DemoSocket, setOffline } from './api';
import './demo.css';
import './layouts.css';
import { household, kids, setDeviceChild } from './family';

globalThis.fetch = demoFetch;
globalThis.WebSocket = DemoSocket as unknown as typeof WebSocket;
// Signing in always works, and comes straight back.
browser.go = (url) => { history.push(new URL(url, window.location.origin).searchParams.get('next') ?? '/'); };

// The app's address lives in ?at=, so the page works from any folder and needs nothing from the
// host. Without it: the start page.
const START = '/start';
const layout = new URLSearchParams(location.search).get('layout');
const trial = layout === 'a' || layout === 'b' ? layout : null;
// Illustrate where the two native items go. The browser has no phone settings.
const phoneTools = (
  <div className="demo-phone-tools">
    <span role="img" aria-label="Notifications"><Bell size={22} /></span>
    <span role="img" aria-label="More"><CircleEllipsis size={22} /></span>
  </div>
);
const history = createBrowserHistory({
  createHref: (href) => `?at=${encodeURIComponent(href)}${trial ? `&layout=${trial}` : ''}`,
  parseLocation: () => {
    const href = new URLSearchParams(window.location.search).get('at') ?? START;
    const url = new URL(href, window.location.origin);
    return { href, pathname: url.pathname, search: url.search, hash: url.hash, state: (window.history.state ?? {}) as never };
  },
});

function where(href: string) {
  const url = new URL(href, window.location.origin);
  const child = url.pathname === '/kid' ? url.searchParams.get('child') : null;
  const screen = url.pathname === START ? 'start' : url.pathname === '/display' ? 'wall' : (child ?? 'parent');
  return { child, screen, path: url.pathname };
}
const useWhere = () => where(useSyncExternalStore((changed) => history.subscribe(changed), () => history.location.href));
// Each screen stands for a device of its own, so what it keeps in the browser is its own too.
storage.name = () => `demo:${where(history.location.href).screen}`;

function Demo() {
  const { child, screen, path } = useWhere();
  const [offline, setOfflineScreens] = useState<ReadonlySet<string>>(new Set());
  const [restarts, setRestarts] = useState(0);
  if (screen === 'start') return <Start />;
  setDeviceChild(child);
  setOffline(offline.has(screen));
  const turn = () => {
    setOfflineScreens(new Set(offline.has(screen) ? [...offline].filter((s) => s !== screen) : [...offline, screen]));
    // What a browser says when its network goes or comes back.
    setTimeout(() => window.dispatchEvent(new Event(offline.has(screen) ? 'online' : 'offline')));
  };
  const name = screen === 'wall' ? 'The wall' : screen === 'parent' ? 'Parent’s app' : `${kids.find((k) => k.id === child)?.name ?? ''}’s iPad`;
  // Keep the same router, cache and field state when navigating into or out of the study.
  const study = trial && ['/', '/inbox', '/chores', '/kid'].includes(path);
  const options = study && path !== '/kid' ? {
    navigation: trial === 'a' ? 'rail' as const : 'bar' as const,
    pinned: trial === 'a' ? ['/', '/inbox', '/children', '/chores', '/calendar'] : ['/', '/inbox', '/chores'],
    tools: phoneTools,
    companion: trial === 'b' && path !== '/inbox' && <aside className="demo-inbox" aria-label="Inbox"><InboxPage /></aside>,
  } : null;
  return (
    <>
      {!study && <div className="demo-strip">
        <span>Made-up family · {name}</span>
        <span className="demo-strip__actions">
          <button type="button" onClick={turn}>{offline.has(screen) ? 'Go online' : 'Go offline'}</button>
          <button type="button" onClick={() => { setRestarts(restarts + 1); }}>Restart</button>
          <button type="button" onClick={() => { history.push(START); }}>All screens</button>
        </span>
      </div>}
      <ManageLayout value={options}>
        <Screen key={`${screen}:${String(restarts)}`} />
      </ManageLayout>
    </>
  );
}

// Each screen stands for a device of its own: a fresh cache and router, the same family.
function Screen() {
  const [app] = useState(() => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { networkMode: 'always' } } });
    return { queryClient, router: createAppRouter(queryClient, history) };
  });
  return (
    <QueryClientProvider client={app.queryClient}>
      <RouterProvider router={app.router} />
    </QueryClientProvider>
  );
}

function Start() {
  const go = (to: string, label: string) => (
    <Button variant="primary" aria-label={`Open ${label}`} onClick={() => { history.push(to); }}>Open</Button>
  );
  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <PageHeader title="OpenCozy click-through" description="Every screen, with a made-up family. What you do on one screen shows on the others, here in this window. Each can go offline and restart on its own. Reload to start over." />
      <List aria-label="Screens">
        <ListRow title="Parent’s app" meta={`Signed in to ${household.name}`} trailing={go('/', 'the parent’s app')} />
        <ListRow title="The wall" meta="The family’s shared screen" trailing={go('/display', 'the wall')} />
        {kids.filter((k) => !k.archived).map((k) => (
          <ListRow key={k.id} leading={<ProfileAvatar name={k.name} color={k.color} size="small" aria-hidden="true" />} title={`${k.name}’s iPad`} trailing={go(`/kid?child=${k.id}`, `${k.name}’s iPad`)} />
        ))}
      </List>
      <p className="pt-6 text-meta text-muted-foreground">
        This screen: {window.innerWidth} × {window.innerHeight}, {/(?:Chrome|Version)\/[\d.]+/.exec(navigator.userAgent)?.[0] ?? navigator.userAgent}
      </p>
    </main>
  );
}

const root = document.getElementById('root');
if (!root) throw new Error('#root missing from index.html');
if (trial) root.dataset.layout = trial;
createRoot(root).render(
  <StrictMode>
    <Demo />
  </StrictMode>,
);
