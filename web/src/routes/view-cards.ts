import type { Child, DisplayScope } from '../api/client';
import type { components } from '../api/schema.gen';

export type ViewCard = components['schemas']['ViewCard'];
export type CardKind = ViewCard['kind'];

interface CardLabel {
  title: string;
  detail: string;
  /** What a display needs to show it. Without one, the card is only on a parent's own display. */
  scope?: DisplayScope;
}

const byHouse = 'It comes from your house.';
/** Every kind of card, the first ones in the standard wall's order. */
export const cardLabels: Record<CardKind, CardLabel> = {
  today: { title: 'Today', detail: 'Each child’s chores and routines.', scope: 'today' },
  tvs: { title: 'TVs', detail: 'Who’s watching, and asking for a TV.', scope: 'tv' },
  calendar: { title: 'Calendar', detail: 'What’s coming up.', scope: 'calendar' },
  meals: { title: 'Meals', detail: 'What’s to eat.', scope: 'meals' },
  home: { title: 'Home tiles', detail: 'The home tiles you allowed, such as a temperature.', scope: 'home' },
  house: { title: 'A card of the house', detail: byHouse, scope: 'home' },
  tasks: { title: 'Tasks', detail: byHouse },
  hours: { title: 'Hours', detail: byHouse },
  training: { title: 'Training', detail: byHouse },
};

/** The kinds whose content is known here. The others stay in a view that has them, and can't be added yet. */
export const knownKinds = ['today', 'tvs', 'calendar', 'meals', 'home'] as const satisfies readonly CardKind[];
export type KnownKind = (typeof knownKinds)[number];
export const isKnown = (kind: CardKind): kind is KnownKind => (knownKinds as readonly CardKind[]).includes(kind);

/** A view has each of these at most once. */
export const cardKey = ({ kind, childId, houseCardId }: ViewCard) => [kind, childId ?? houseCardId].filter(Boolean).join(':');

export const cardTitle = ({ kind, childId, houseCardId }: ViewCard, kids: readonly Pick<Child, 'id' | 'name'>[] = [], catalog?: ReadonlyMap<string, { title: string; kind: string }>) => {
  if (kind === 'house' && houseCardId) {
    const item = catalog?.get(houseCardId);
    if (item) return item.title + (item.kind === 'camera' ? ' · Camera' : '');
  }
  if (!childId) return cardLabels[kind].title;
  const name = kids.find((k) => k.id === childId)?.name;
  return name ? `${name}’s day` : 'The day of a child who is archived';
};

/** With one more card at the end. All children's day and one child's don't go together, so the new one takes the other's place. */
export function withCard(cards: readonly ViewCard[], card: ViewCard): ViewCard[] {
  const clash = (c: ViewCard) => cardKey(c) === cardKey(card) || (c.kind === 'today' && card.kind === 'today' && (!c.childId || !card.childId));
  const at = cards.findIndex(clash);
  const rest = cards.filter((c) => !clash(c));
  return at < 0 ? [...rest, card] : rest.toSpliced(at, 0, card);
}

/** The list with this one a place further up or down. */
export function moved<T>(list: readonly T[], from: number, by: -1 | 1): T[] {
  const next = list.filter((_, i) => i !== from);
  next.splice(from + by, 0, ...list.slice(from, from + 1));
  return next;
}

/** A saved placement grants no rights to a house card. */
export function localCard<T>(card: ViewCard, scopes: DisplayScope[], catalog?: ReadonlyMap<string, T>) {
  if (card.kind !== 'house' || !card.houseCardId || !scopes.includes('home')) return;
  return catalog?.get(card.houseCardId);
}
