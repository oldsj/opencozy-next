import type { ReactNode } from 'react';

import { DashboardGrid, DashboardItem, EmptyState } from '@app/design';

import type { Child } from '../api/client';
import type { components } from '../api/schema.gen';
import { DisplayCalendar } from './display-calendar';
import { DisplayHome } from './display-home';
import { DisplayMeals } from './display-meals';
import { DisplayTvs } from './display-tv';
import { cardKey, cardLabels, isKnown, knownKinds, type KnownKind, type ViewCard } from './view-cards';

export type WallPage = components['schemas']['WallPage'];

// One page of the wall display: a view that a parent chose for it, or the standard wall, which is the
// people board and then every card this display may show, two to a row. `session` is undefined until the
// first answer, so that no other card shows first, and null when there was none.
// `at`: the household's time, by the server's clock.
export function WallView({
  session,
  page,
  at,
  kids = [],
  day,
}: {
  session: components['schemas']['DisplaySession'] | null | undefined;
  /** Missing for the standard wall. */
  page: WallPage | undefined;
  at: number;
  kids?: readonly Pick<Child, 'id' | 'name' | 'color'>[] | undefined;
  /** The day of this child, or without one of all of them. */
  day: (childId: string | undefined) => ReactNode;
}) {
  if (session === undefined) return null;
  const show: Record<Exclude<KnownKind, 'today'>, ReactNode> = { tvs: <DisplayTvs />, calendar: <DisplayCalendar at={at} kids={kids} />, meals: <DisplayMeals at={at} />, home: <DisplayHome /> };
  const standard = () => knownKinds.filter((kind) => kind === 'today' || session?.scopes.some((s) => s === cardLabels[kind].scope)).map((kind): ViewCard => ({ kind, size: 'half' }));
  const cards = page?.cards ?? standard();
  const shown = cards.flatMap((card) => (isKnown(card.kind) ? [{ ...card, kind: card.kind }] : []));
  // What only the other pages have is loaded too: the saved day needs it when there is no internet.
  const here = new Set(shown.map(({ kind }) => kind));
  const elsewhere = new Set((session?.pages ?? []).flatMap((p) => p.cards.map(({ kind }) => kind)).filter(isKnown).filter((kind) => !here.has(kind)));
  return (
    <>
      {shown.length === 0 ? (
        <EmptyState variant="surface" title="Nothing to show here" description="This display can’t show the cards of this page. A parent can choose another under Displays." />
      ) : (
        // Beside a card that is left out, a half would leave a hole.
        <DashboardGrid fill={!page || shown.length < cards.length}>
          {shown.map((card) => (
            <DashboardItem key={cardKey(card)} size={card.kind === 'today' && !card.childId ? 'full' : card.size}>
              {card.kind === 'today' ? day(card.childId) : show[card.kind]}
            </DashboardItem>
          ))}
        </DashboardGrid>
      )}
      <div hidden>{[...elsewhere].map((kind) => kind !== 'today' && <div key={kind}>{show[kind]}</div>)}</div>
    </>
  );
}
