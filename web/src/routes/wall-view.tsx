import type { ReactNode } from 'react';

import { DashboardGrid, DashboardItem, EmptyState } from '@app/design';

import type { Child, DisplayScope } from '../api/client';
import type { components } from '../api/schema.gen';
import { DisplayCalendar } from './display-calendar';
import { DisplayHome } from './display-home';
import { DisplayMeals } from './display-meals';
import { DisplayTvs } from './display-tv';

export type ViewCard = components['schemas']['ViewCard'];
export type CardKind = ViewCard['kind'];

/** Every kind of card, in the standard wall's order, with the scope a display needs for it. */
export const cardLabels: Record<CardKind, { title: string; detail: string; scope: DisplayScope }> = {
  today: { title: 'Today', detail: 'Each child’s chores and routines.', scope: 'today' },
  tvs: { title: 'TVs', detail: 'Who’s watching, and asking for a TV.', scope: 'tv' },
  calendar: { title: 'Calendar', detail: 'What’s coming up.', scope: 'calendar' },
  meals: { title: 'Meals', detail: 'What’s to eat.', scope: 'meals' },
  home: { title: 'Home', detail: 'The home tiles you allowed, such as a temperature.', scope: 'home' },
};
export const cardKinds = Object.keys(cardLabels) as CardKind[];

// The wall display's Today tab: the view a parent chose for it, or the standard wall, which is the
// people board (`children`) and then every card this display may show, two to a row. `session` is
// undefined until the first answer, so that no other card shows first, and null when there was none.
// `at`: the household's time, by the server's clock.
export function WallView({
  session,
  at,
  kids = [],
  children,
}: {
  session: components['schemas']['DisplaySession'] | null | undefined;
  at: number;
  kids?: readonly Pick<Child, 'id' | 'name' | 'color'>[] | undefined;
  children: ReactNode;
}) {
  const show: Record<CardKind, ReactNode> = { today: children, tvs: <DisplayTvs />, calendar: <DisplayCalendar at={at} kids={kids} />, meals: <DisplayMeals at={at} />, home: <DisplayHome /> };
  if (session === undefined) return null;
  const cards: readonly ViewCard[] =
    session?.cards ?? cardKinds.filter((kind) => kind === 'today' || session?.scopes.includes(cardLabels[kind].scope)).map((kind) => ({ kind, size: 'half' }));
  if (cards.length === 0) {
    return <EmptyState variant="surface" title="Nothing to show here" description="This display isn’t allowed to show the cards of its view. A parent can choose another under Displays." />;
  }
  return (
    <DashboardGrid fill={!session?.cards}>
      {cards.map(({ kind, size }) => (
        <DashboardItem key={kind} size={kind === 'today' ? 'full' : size}>
          {show[kind]}
        </DashboardItem>
      ))}
    </DashboardGrid>
  );
}
