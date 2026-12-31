// Only the demo build resolves TodayBoard's imports here. The board still owns
// the clock, notices, real chore actions, saved day, and Rewards.
import { Children, createContext, isValidElement, useContext, useState, type ComponentProps, type ReactNode } from 'react';
import { House, LayoutDashboard, Pencil, Sun } from 'lucide-react';
import { Sheet, TabBar as Tabs, type TabBarProps } from '@app/design';

import { WallView as Board } from '../../src/routes/wall-view';
import { DisplayTvs } from '../../src/routes/display-tv';
import { DisplayMeals } from '../../src/routes/display-meals';
import { DisplayCalendar } from '../../src/routes/display-calendar';
import { Layout, type Slot } from '../src/Layout';
import { cardKey, cardsFor, tabsFor, type View } from '../src/views';
import { unreachable, useHouse } from '../src/house';
import { HomeTile } from './cards';
import { ViewEditor } from './preferences';
import { localCards, useChoices } from './view-state';

export * from '@app/design';
interface Navigation {
  tabs: View[];
  active: View;
  select: (id: string) => void;
  edit: (() => void) | undefined;
  editing: boolean;
  close: () => void;
}
const WallContext = createContext<Navigation | null>(null);

export function WallDisplay({ children, enabled, askToEdit, pad, cancel }: {
  children: ReactNode; enabled: boolean; askToEdit: (() => Promise<string>) | undefined;
  pad: ReactNode; cancel: () => void;
}) {
  const { wall, views } = useChoices();
  const tabs = tabsFor(views, wall);
  const [chosen, choose] = useState('');
  const [editing, setEditing] = useState(false);
  const active = tabs.find(v => v.id === chosen) ?? tabs[0];
  if (!active || !enabled) return children;
  const edit = askToEdit && (() => {
    void askToEdit().then(answer => { if (answer === 'done' && !document.hidden) setEditing(true); });
  });
  return (
    <WallContext value={{ tabs, active, select: choose, edit, editing, close: () => { setEditing(false); } }}>
      {children}
      {pad && <Sheet title="Parent PIN" open onClose={cancel} className="wall-pad">{pad}</Sheet>}
    </WallContext>
  );
}

export function TabBar({ items, ...props }: TabBarProps) {
  const navigation = useContext(WallContext);
  const [today, rewards] = items;
  if (!navigation || !today || !rewards) return <Tabs items={items} {...props} />;
  const { tabs, active, select, edit } = navigation;
  const links: TabBarProps['items'] = tabs.map(view => ({
    href: '#view-' + view.id, label: view.name,
    icon: view.id === 'today' ? Sun : view.id === 'home' ? House : LayoutDashboard,
    current: !!today.current && active.id === view.id,
    onClick(event) { today.onClick?.(event); select(view.id); },
  }));
  return <Tabs {...props} items={[...links, rewards, ...edit && today.current ? [{
    href: '#edit', label: 'Edit', icon: Pencil, className: 'wall-edit',
    onClick(event: React.MouseEvent<HTMLAnchorElement>) { event.preventDefault(); edit(); },
  }] : []]} />;
}

export function WallView(props: ComponentProps<typeof Board>) {
  const navigation = useContext(WallContext);
  const { wall, local } = useChoices();
  const { view: snapshot } = useHouse();
  const { session, at, kids, children } = props;
  if (!navigation || !session) return <Board {...props} />;
  const { active, editing, close } = navigation;
  const display = { ...wall, scopes: wall.scopes.filter(scope => session.scopes.includes(scope)) };
  const house = localCards(snapshot, local);
  const cards = cardsFor(active, display, new Set(house.keys()));
  // TodayBoard keys each PersonCard by child ID. Keep the original element
  // and tick handlers when a parent separates the children.
  const days = new Map<string, ReactNode>();
  if (isValidElement<{ children: ReactNode }>(children)) {
    Children.forEach(children.props.children, day => {
      if (isValidElement(day) && day.key) days.set(day.key, day);
    });
  }
  const slots: Slot[] = [];
  for (const card of cards) {
    let content: ReactNode;
    switch (card.kind) {
      case 'today': content = card.childId ? days.get(card.childId) : children; break;
      case 'tvs': content = <DisplayTvs />; break;
      case 'calendar': content = <DisplayCalendar at={at} kids={kids ?? []} />; break;
      case 'meals': content = <DisplayMeals at={at} />; break;
      case 'house': {
        const item = house.get(card.houseCardId);
        if (item) content = <HomeTile item={item} wall />;
        break;
      }
      case 'personal': continue;
    }
    if (content) slots.push({ id: cardKey(card), size: card.size, content });
  }
  return (
    <div className="wall-layout house-home" key={active.id}>
      <Layout cards={slots} />
      {snapshot.house === 'silent' && cards.some(c => c.kind === 'house') &&
        <p className="house-warning mt-4" role="status">{unreachable(snapshot.since)}</p>}
      {editing && <ViewEditor atWall view={active} display={display} close={close} />}
    </div>
  );
}
