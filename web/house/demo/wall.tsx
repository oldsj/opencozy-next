// Only the demo build resolves TodayBoard's two imports here. Leave TodayBoard
// in charge of its live queries, ticks, errors, clock and Rewards tab.
import { createContext, useContext, type ComponentProps, type ReactNode } from 'react';
import { House, Sun } from 'lucide-react';
import { TabBar as Tabs, type TabBarProps } from '@app/design';

import { WallView as Board } from '../../src/routes/wall-view';
import { DisplayMeals } from '../../src/routes/display-meals';
import { DisplayCalendar } from '../../src/routes/display-calendar';
import { Home, HomeLine } from '../src/Home';
import { Rules, useChoices } from './preferences';

export * from '@app/design';
export const WallContext = createContext<{
  enabled: boolean; home: boolean; show: (home: boolean) => void; pad: ReactNode;
}>({ enabled: false, home: false, show: () => undefined, pad: null });

export function TabBar({ items, ...props }: TabBarProps) {
  const { enabled, home, show } = useContext(WallContext);
  const [today, rewards] = items;
  if (!enabled || !today || !rewards) return <Tabs items={items} {...props} />;
  return <Tabs {...props} items={[
    { ...today, icon: Sun, current: today.current === true && !home, onClick(event) { show(false); today.onClick?.(event); } },
    { href: '#home', icon: House, label: 'Home', current: home, onClick(event) { today.onClick?.(event); show(true); } },
    { ...rewards, onClick(event) { show(false); rewards.onClick?.(event); } },
  ]} />;
}

export function WallView(props: ComponentProps<typeof Board>) {
  const { enabled, home, show, pad } = useContext(WallContext);
  const { allowed, arranged } = useChoices();
  const { session, at, kids } = props;
  if (!session) return <Board {...props} />;
  const calendar = { id: 'calendar', content: <DisplayCalendar at={at} kids={kids ?? []} /> };
  const meals = { id: 'meals', content: <DisplayMeals at={at} /> };
  const family = [calendar, meals].filter(c => session.scopes.some(scope => scope === c.id));
  const fixed = session.scopes.filter(scope => scope === 'today' || scope === 'tv');
  const custom = arranged && enabled;
  return (
    <div className="wall-layout">
      <Board {...props} session={{ household: session.household, scopes: fixed }} />
      <div className="wall-bottom" key={home ? 'home' : 'today'}>
        {home && enabled
          ? <Home wall allowed={allowed} arrangement={arranged} padView={pad}
              extra={[{ id: 'rules', content: <Rules /> }, ...custom ? family : []]} />
          : <>
            {enabled && <HomeLine open={() => { show(true); }} allowed={allowed} />}
            {!custom && <div className="house-grid">{family.map(c => <div key={c.id}>{c.content}</div>)}</div>}
          </>}
      </div>
    </div>
  );
}
