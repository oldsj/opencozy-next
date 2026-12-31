import type { Display } from '../../src/api/client';
import type { components } from '../../src/api/schema.gen';
import type { CardKind, ViewCard as BaseCard } from '../../src/routes/wall-view';

export type HouseId = `h${number}`;
export type PersonalCard = 'tasks' | 'hours' | 'training';
export type ViewCard = Pick<BaseCard, 'size'> & (
  | { kind: Exclude<CardKind, 'today' | 'home'> }
  | { kind: 'today'; childId?: string }
  | { kind: 'house'; houseCardId: HouseId }
  | { kind: 'personal'; card: PersonalCard; ownerId: string }
);
export type View = Omit<components['schemas']['View'], 'cards'> & {
  cards: ViewCard[];
  ownerId?: string;
};
export type Screen = Pick<Display, 'id' | 'name' | 'scopes'> & {
  viewIds: string[];
  ownerId?: string;
};

export function cardKey(card: ViewCard) {
  switch (card.kind) {
    case 'house': return card.houseCardId;
    case 'personal': return card.card;
    case 'today': return card.childId ? 'today-' + card.childId : 'today';
    default: return card.kind;
  }
}

export function belongsTo(view: View, display: Screen) {
  return view.ownerId === undefined || (!!display.ownerId && view.ownerId === display.ownerId);
}

// A view records placement only. The house list is already filtered by both
// the agent's inventory and the display's local permissions.
export function mayShow(card: ViewCard, view: View, display: Screen, available: ReadonlySet<HouseId>) {
  if (!belongsTo(view, display)) return false;
  switch (card.kind) {
    case 'personal': return !!view.ownerId && card.ownerId === view.ownerId;
    case 'house': return display.scopes.includes('home') && available.has(card.houseCardId);
    case 'today': case 'calendar': case 'meals': return display.scopes.includes(card.kind);
    case 'tvs': return display.scopes.includes('tv');
    default: return false;
  }
}

export function cardsFor(view: View, display: Screen, available: ReadonlySet<HouseId>) {
  if (!display.viewIds.includes(view.id)) return [];
  return view.cards.filter(card => mayShow(card, view, display, available));
}

export function tabsFor(views: View[], display: Screen) {
  return display.viewIds.flatMap(id => views.filter(view => view.id === id && belongsTo(view, display)));
}
