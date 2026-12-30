import { useSyncExternalStore } from 'react';
import type { Snapshot } from '../src/client';
import { inventory, type HouseItem, type LocalList } from '../src/catalog';
import { cardKey, type ViewCard, type View, type HouseId, type Screen } from '../src/views';
import { houseIds, initialList } from './cottage';

export function localCards(view: Snapshot, list: LocalList) {
  const items = new Map<HouseId, HouseItem>();
  for (const item of inventory(view, list)) {
    const id = houseIds.get(item.key);
    if (id) items.set(id, item);
  }
  return items;
}

export const houseCard = (houseCardId: HouseId): ViewCard => ({ kind: 'house', houseCardId, size: 'half' });
const homeIds: HouseId[] = ['h1', 'h14', 'h13', 'h2', 'h3', 'h4', 'h5', 'h6'];
const ownerId = 'adult-1';
export const familyCards: ViewCard[] = [
  { kind: 'today', size: 'full' }, { kind: 'tvs', size: 'full' },
  { kind: 'calendar', size: 'half' }, { kind: 'meals', size: 'half' },
];
const initialViews: View[] = [
  { id: 'today', name: 'Today', version: 1, cards: familyCards },
  { id: 'home', name: 'Home', version: 1, cards: homeIds.map(houseCard) },
  { id: 'office', name: 'Office', version: 1, ownerId, cards: [
    houseCard('h2'), houseCard('h1'), houseCard('h12'), houseCard('h13'), houseCard('h14'),
    { kind: 'personal', card: 'tasks', size: 'half', ownerId },
    { kind: 'personal', card: 'hours', size: 'half', ownerId },
    { kind: 'personal', card: 'training', size: 'full', ownerId },
  ] },
];
export const office: Screen = { id: 'office', name: 'Office', ownerId, scopes: ['home'], viewIds: ['office'] };
const wall: Screen = {
  id: 'wall', name: 'Family wall', scopes: ['today', 'tv', 'calendar', 'meals', 'home'], viewIds: ['today', 'home'],
};

type Choices = { views: View[]; wall: Screen; local: LocalList; paused: boolean };
let choices: Choices = { views: initialViews, wall, local: initialList, paused: false };
const listeners = new Set<() => void>();
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export function change(patch: Partial<Choices>) {
  choices = { ...choices, ...patch };
  for (const fn of listeners) fn();
}
export const useChoices = () => useSyncExternalStore(subscribe, () => choices);

export function saveView(view: View) {
  const updated = { ...view, name: view.name.trim(), version: view.version + 1 };
  if (view.version === 0) {
    change({ views: [...choices.views, updated], wall: { ...choices.wall, viewIds: [...choices.wall.viewIds, view.id] } });
  } else change({ views: choices.views.map(v => v.id === view.id ? updated : v) });
}

export function toggleToday(id: HouseId) {
  const today = choices.views.find(v => v.id === 'today');
  if (!today) return;
  const cards = today.cards.slice();
  const index = cards.findIndex(card => cardKey(card) === id);
  if (index !== -1) cards.splice(index, 1);
  else cards.push(houseCard(id));
  if (cards.length) saveView({ ...today, cards });
}

// Try more simulates discovering a second door. Leave it in saved views
// when it goes away, so a parent can remove the missing card.
let discovered = false;
export function discoverDoor() {
  if (discovered) return;
  discovered = true;
  const home = choices.views.find(v => v.id === 'home');
  if (home && !home.cards.some(card => cardKey(card) === 'h12')) {
    saveView({ ...home, cards: [...home.cards, houseCard('h12')] });
  }
}
