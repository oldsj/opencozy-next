// The click-through: the real screens with a made-up family and no server (`pnpm build:demo`).
// Its own page and build, so nothing here can reach the app's (`make demo` checks that).
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createBrowserHistory, RouterProvider } from '@tanstack/react-router';
import { lazy, StrictMode, Suspense, useEffect, useState, useSyncExternalStore } from 'react';
import { createRoot } from 'react-dom/client';

import { List, ListRow, PageHeader, ProfileAvatar, Button, Section } from '@app/design';

import { APP_NAME } from '../src/app-name';
import { storage } from '../src/offline/saved';
import { createAppRouter } from '../src/router';
import { claudeKey, proposalsKey } from '../src/routes/claude/state';
import { PretendHelp } from '../src/routes/help/setup';
import { browser } from '../src/signin';
import { demoFetch, DemoSocket, setOffline } from './api';
import './demo.css';
import { claude, household, kids, selectDisplay, setDeviceChild } from './family';
import type { Example } from './claude';

const DemoHome = lazy(() => import('./DemoHome'));

globalThis.fetch = demoFetch;
globalThis.WebSocket = DemoSocket as unknown as typeof WebSocket;
// Signing in always works, and comes straight back.
browser.go = (url) => { history.push(new URL(url, window.location.origin).searchParams.get('next') ?? '/'); };

// The app's address lives in ?at=, so the page works from any folder and needs nothing from the
// host. Without it: the start page.
const START = '/start';
const history = createBrowserHistory({
  createHref: (href) => `?at=${encodeURIComponent(href)}`,
  parseLocation: () => {
    const href = new URLSearchParams(window.location.search).get('at') ?? START;
    const url = new URL(href, window.location.origin);
    return { href, pathname: url.pathname, search: url.search, hash: url.hash, state: (window.history.state ?? {}) as never };
  },
});

function where(href: string) {
  const url = new URL(href, window.location.origin);
  const child = url.pathname === '/kid' ? url.searchParams.get('child') : null;
  const screen = url.pathname === START ? 'start' : url.pathname === '/display' ? url.searchParams.has('office') ? 'office' : 'wall' : (child ?? 'parent');
  return { child, screen, help: url.pathname.startsWith('/help') };
}
const useWhere = () => where(useSyncExternalStore((changed) => history.subscribe(changed), () => history.location.href));
// Each screen stands for a device of its own, so what it keeps in the browser is its own too.
storage.name = () => `demo:${where(history.location.href).screen}`;

function Demo() {
  const { child, screen, help } = useWhere();
  const [offline, setOfflineScreens] = useState<ReadonlySet<string>>(new Set());
  const [more, open] = useState(false);
  const [restarts, setRestarts] = useState(0);
  if (screen === 'start') return <Start />;
  setDeviceChild(child);
  selectDisplay(screen === 'office');
  setOffline(offline.has(screen));
  const turn = () => {
    setOfflineScreens(new Set(offline.has(screen) ? [...offline].filter((s) => s !== screen) : [...offline, screen]));
    // What a browser says when its network goes or comes back.
    setTimeout(() => window.dispatchEvent(new Event(offline.has(screen) ? 'online' : 'offline')));
  };
  const name = screen === 'wall' ? 'The wall' : screen === 'office' ? 'Office' : screen === 'parent' ? 'Parent’s app' : `${kids.find((k) => k.id === child)?.name ?? ''}’s iPad`;
  const app = <Screen key={screen + String(restarts)} />;
  return (
    <>
      <div className="demo-strip">
        {help ? <span className="demo-strip__must">Pretend answers</span> : <span>Made-up family<span className="hidden sm:inline"> · {name}</span></span>}
        <span className="demo-strip__actions">
          {!child && !help && <button type="button" onClick={() => { open(true); }}>Try more</button>}
          {!help && <button type="button" onClick={turn}>{offline.has(screen) ? 'Go online' : 'Go offline'}</button>}
          <button type="button" onClick={() => { setRestarts(restarts + 1); }}>Restart</button>
          <button type="button" onClick={() => { history.push(START); }}>All screens</button>
        </span>
      </div>
      {child ? app : (
        <Suspense fallback={null}>
          <DemoHome key={screen + String(restarts)} more={more} close={() => { open(false); }}
            extra={more && screen === 'parent' && <PretendClaude close={() => { open(false); }} />}>{app}</DemoHome>
        </Suspense>
      )}
    </>
  );
}

function PretendClaude({ close }: { close: () => void }) {
  const on = useSyncExternalStore(claude.subscribe, () => claude.state().on);
  const [error, setError] = useState<string>();
  if (!on) return null;
  const choose = (example: Example) => () => {
    const problem = claude.propose(example);
    if (problem) { setError(problem); return; }
    close();
    if (history.location.pathname === '/claude') history.push('/inbox');
  };
  return (
    <Section title="Pretend to be Claude" description="See what you suggest in the Inbox.">
      <Button onClick={choose('dinners')}>Dinners for next week</Button>
      <Button onClick={choose('chores')}>Chores for Saturday</Button>
      <Button onClick={choose('trouble')}>A suggestion with trouble</Button>
      {error && <p role="alert">{error}</p>}
    </Section>
  );
}

// Each screen stands for a device of its own: a fresh cache and router, the same family.
function Screen() {
  const [app] = useState(() => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { networkMode: 'always' } } });
    return { queryClient, router: createAppRouter(queryClient, history) };
  });
  useEffect(() => claude.subscribe(() => {
    void app.queryClient.invalidateQueries({ queryKey: claudeKey });
    void app.queryClient.invalidateQueries({ queryKey: proposalsKey });
  }), [app]);
  return (
    <QueryClientProvider client={app.queryClient}>
      <PretendHelp value={true}><RouterProvider router={app.router} /></PretendHelp>
    </QueryClientProvider>
  );
}

function Start() {
  const go = (to: string, label: string) => (
    <Button variant="primary" aria-label={`Open ${label}`} onClick={() => { history.push(to); }}>Open</Button>
  );
  return (
    <main className="mx-auto max-w-2xl px-4 py-10">
      <PageHeader title={`${APP_NAME} click-through`} description="Every screen, with a made-up family. What you do on one screen shows on the others, here in this window. Each can go offline and restart on its own. Reload to start over." />
      <p className="mb-5 text-muted-foreground">
        New in Home · Try the garage door and alarm on the wall or phone. Choose Try more to make the alarm ring.
        Use 271828 on the practice pad. In the parent’s app, add a house card under Views and choose its screen under Displays.
      </p>
      <List aria-label="Screens">
        <ListRow title="Parent’s phone" meta="Home · Doors, rooms and cameras" trailing={go('/home', 'Home on the phone')} />
        <ListRow title="Office" meta="Sam’s cameras, doors, tasks, hours and training" trailing={go('/display?office', 'the office')} />
        <ListRow title="Parent’s app" meta={`Signed in to ${household.name}`} trailing={go('/', 'the parent’s app')} />
        <ListRow title="AI help" meta="Pretend answers. Try “Dinner tonight” or “Try a problem”. Alex agrees after a moment." trailing={go('/help', 'AI help')} />
        <ListRow title="In the Claude app" meta="Choose Read and decide under In the Claude app in Household. After Alex agrees, use Try more to pretend to be Claude." trailing={go('/household', 'Household')} />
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
createRoot(root).render(
  <StrictMode>
    <Demo />
  </StrictMode>,
);
