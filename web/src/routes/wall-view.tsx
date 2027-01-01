import { House } from 'lucide-react';
import type { ReactNode } from 'react';

import { EmptyState, Notice, Widget } from '@app/design';

import type { Child } from '../api/client';
import type { components } from '../api/schema.gen';
import { useCheckingHome, useLocalHome } from '../local-home';
import type { DisplaySession } from '../offline/saved';
import { DisplayCalendar } from './display-calendar';
import { DisplayHome } from './display-home';
import { DisplayMeals } from './display-meals';
import { DisplayTvs } from './display-tv';
import { Layout, type Slot } from './Layout';
import { cardKey, cardLabels, isKnown, knownKinds, localCard, type KnownKind, type ViewCard } from './view-cards';

export type WallPage = components['schemas']['WallPage'];

export function WallView({ session, page, atHome, at, kids = [], day }: {
  session: DisplaySession | null | undefined;
  page: WallPage | undefined;
  atHome: boolean;
  at: number;
  kids?: readonly Pick<Child, 'id' | 'name' | 'color'>[] | undefined;
  day: (childId: string | undefined) => ReactNode;
}) {
  const local = useLocalHome();
  const checking = useCheckingHome();
  if (session === undefined) return null;
  const show: Record<Exclude<KnownKind, 'today'>, ReactNode> = {
    tvs: <DisplayTvs />, calendar: <DisplayCalendar at={at} kids={kids} />, meals: <DisplayMeals at={at} />, home: <DisplayHome />,
  };
  const allowed = (kind: KnownKind) => kind === 'today' || session?.scopes.some(s => s === cardLabels[kind].scope);
  // With a house, Home shows more than the tiles, so the standard wall leaves
  // them out. It has no placeholder while checking. A chosen card stays.
  const standard = () => knownKinds.filter(kind => (kind !== 'home' || (!local && !checking)) && allowed(kind)).map((kind): ViewCard => ({ kind, size: 'half' }));
  const cards = atHome ? [] : page?.cards ?? standard();
  const slots: Slot[] = [];
  const here = new Set<KnownKind>();
  // Without a house, or while it is silent, nobody can tell whether a card is gone.
  // With one the text is the same for a card that is gone and one that isn't for this screen.
  const missing = !local && checking ? 'Checking the house…'
    : local?.view.house === 'connected' ? 'This card isn’t available here. A parent can take it off this page.'
    : 'Can’t reach the house.';
  let hasLocal = false;
  for (const card of cards) {
    const { kind, size, childId } = card;
    const id = cardKey(card);
    if (kind === 'house') {
      if (!session?.scopes.includes('home')) continue;
      const item = localCard(card, session.scopes, local?.catalog);
      hasLocal = true;
      slots.push({ id, size, content: local && item ? <local.HouseCard item={item} wall />
        : <Widget title={cardLabels.house.title} icon={House}><p>{missing}</p></Widget> });
    } else if (isKnown(kind) && allowed(kind)) {
      here.add(kind);
      slots.push({
        id, size: kind === 'today' && !childId ? 'full' : size,
        content: kind === 'today' ? day(childId) : show[kind],
      });
    }
  }

  // Keep other pages' family answers warm for the saved day. Never
  // mount another page's local controls, cameras or private cards.
  const others = session?.pages?.length ? session.pages.flatMap(p => p.cards) : standard();
  const elsewhere = new Set(others.map(c => c.kind)
    .filter(isKnown).filter(kind => kind !== 'home' && allowed(kind) && !here.has(kind)));
  const family = <Layout cards={slots} fill={!page || slots.length < cards.length} />;
  // The session identifies the display and its own pages. The house says
  // whose account it reads. None of these come from the saved day.
  const owner = page?.mine === true && session?.scopes.includes('home') ? session.ownerId : undefined;
  return (
    <>
      {hasLocal && local?.warning && <Notice tone="attention">{local.warning}</Notice>}
      {atHome && local ? <local.Home wall />
        : local && owner && owner === local.view.plans_owner ? <local.Office key={owner} owner={owner} cards={cards} slots={slots} />
        : slots.length ? family
        : <EmptyState variant="surface" title="Nothing to show here" description="This display can’t show the cards of this page. A parent can choose another under Displays." />}
      <div hidden>{[...elsewhere].map(kind => kind !== 'today' && <div key={kind}>{show[kind]}</div>)}</div>
    </>
  );
}
