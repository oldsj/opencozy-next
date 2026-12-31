import { useState, useSyncExternalStore } from 'react';
import { createMemoryHistory, RouterProvider } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Gift, House, Inbox, Settings, Sun } from 'lucide-react';
import { Button, Sheet, TabBar, Widget } from '@app/design';

import { createAppRouter } from '../../src/router';
import { browser } from '../../src/signin';
import { useWaiting } from '../../src/shell';
import { household } from '../../demo/family';
import { HomeLine } from '../src/Home';
import { unreachable, useHouse } from '../src/house';
import { PhoneCards } from './cards';
import { ConnectedHome } from './phone-today';
import { WallSettings } from './preferences';
import type { ReactNode } from 'react';

export function Phone({ enabled, offline, away, switchPlace, pad, cancel }: {
  cancel: () => void;
  enabled: boolean; offline: boolean; away: boolean; switchPlace: () => void; pad: ReactNode;
}) {
  const query = useQueryClient();
  const { view } = useHouse();
  const [app] = useState(() => {
    const history = createMemoryHistory({ initialEntries: ['/'] });
    browser.go = url => { history.push(new URL(url, window.location.origin).searchParams.get('next') ?? '/'); };
    return { history, router: createAppRouter(query, history) };
  });
  const path = useSyncExternalStore(changed => app.history.subscribe(changed), () => app.history.location.pathname);
  const [page, select] = useState(enabled ? 'home' : 'family');
  const [settings, edit] = useState(false);
  const waiting = useWaiting(!offline);
  const family = (href: string) => { select('family'); app.history.push(href); };
  const top = page === 'family' ? path === '/rewards' ? 'rewards' : path === '/' ? 'today' : '' : page;
  const tabs = [
    { id: 'today', label: 'Today', icon: Sun, go: () => { family('/'); } },
    ...enabled ? [{ id: 'home', label: 'Home', icon: House, go: () => { select('home'); } }] : [],
    { id: 'rewards', label: 'Rewards', icon: Gift, go: () => { family('/rewards'); } },
    { id: 'settings', label: 'Settings', icon: Settings, go: () => { select('settings'); } },
  ];
  return (
    <div className="phone">
      {page !== 'family' && <header className="phone-head">
        <span><House size={20} />{household.name}</span>
        {offline ? <Button onClick={switchPlace}>{away ? 'Away' : 'At home'}</Button>
          : <Button variant="quiet" onClick={() => { family('/inbox'); }}><Inbox size={19} /> Inbox {waiting}</Button>}
      </header>}
      {offline && <p className="house-warning">Internet down · {away ? 'Away from home' : 'At home'}</p>}
      {page === 'home' && (
        <main className="phone-content">
          <div className="phone-title">
            <h1>Home</h1>
            <p role="status">{view.house === 'silent' ? unreachable(view.since)
              : new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric' })}</p>
          </div>
          <PhoneCards />
        </main>
      )}
      {page === 'settings' && (
        <main className="phone-content house-stack">
          <h1>Settings</h1>
          {!offline && <Button onClick={() => { family('/household'); }}>Household settings</Button>}
          {enabled ? <WallSettings /> : (
            <Widget title="Smart home">
              <Button onClick={() => { edit(true); }}>Connect a home</Button>
              {settings && <p className="house-meta">Choose Connected in the demo to try it. No real house is connected.</p>}
            </Widget>
          )}
        </main>
      )}
      <div className="family-pages" hidden={page !== 'family'}>
        {enabled && top === 'today' && <HomeLine open={() => { select('home'); }} />}
        {offline ? <p className="phone-content">The family pages need the internet. The wall keeps today’s chores.</p>
          : <ConnectedHome value={enabled}><RouterProvider router={app.router} /></ConnectedHome>}
      </div>
      <TabBar items={tabs.map(item => ({
        href: '#' + item.id, label: item.label, icon: item.icon, current: item.id === top,
        onClick(event) { event.preventDefault(); item.go(); },
      }))} />
      {pad && <Sheet open title="Parent PIN" className="house-sheet" onClose={cancel}>{pad}</Sheet>}
    </div>
  );
}
