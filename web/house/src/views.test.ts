import { expect, it } from 'vitest';
import { inventory } from './catalog';
import { needsPin, type Snapshot } from './client';
import { doorActions } from './doors';
import { cardsFor, tabsFor, type Screen, type View } from './views';

const wall: Screen = { id: 'wall', name: 'Wall', viewIds: ['v1'], scopes: ['today', 'home'] };
const family: View = { id: 'v1', name: 'Today', version: 1, cards: [
  { kind: 'today', size: 'full' }, { kind: 'tvs', size: 'half' },
  { kind: 'house', houseCardId: 'h1', size: 'half' }, { kind: 'house', houseCardId: 'h2', size: 'full' },
] };
const snapshot: Snapshot = {
  house: 'connected', since: null, rooms: ['Deck'],
  devices: [
    { kind: 'door', name: 'door', room: 'Deck', state: 'closed' },
    { kind: 'lock', name: 'bolt', room: 'Deck', state: 'locked' },
    { kind: 'fan', name: 'fan', room: 'Deck', state: { on: false } },
    { kind: 'light', name: 'lamp', room: 'Deck', state: { on: true } },
  ],
  cameras: [
    { name: 'gate', label: 'Gate', needs_pin: false, moved_at: null },
    { name: 'den', label: 'Den', needs_pin: true, moved_at: null },
  ],
};

it('keeps the display scopes, assigned tabs and local list in force even for saved cards', () => {
  expect(cardsFor(family, wall, new Set(['h1']))).toEqual([family.cards[0], family.cards[2]]);
  expect(cardsFor(family, { ...wall, scopes: ['today'] }, new Set(['h1']))).toEqual([family.cards[0]]);
  expect(cardsFor(family, { ...wall, viewIds: [] }, new Set(['h1']))).toEqual([]);
  const cards = inventory(snapshot, { devices: ['fan', 'door'], cameras: ['gate'], rules: false });
  expect(cards.map(c => c.key)).toEqual(['cameras', 'room-Deck', 'camera-gate']);
  expect(cards.flatMap(c => c.kind === 'room' ? c.devices.map(d => d.name) : [])).toEqual(['fan']);
  expect(cards.flatMap(c => c.kind === 'cameras' ? c.cameras.map(d => d.name) : [])).toEqual(['gate']);
});

it('requires the same personal owner on the view, card and screen', () => {
  const privateView: View = { ...family, ownerId: 'one', cards: [
    { kind: 'personal', card: 'training', ownerId: 'one', size: 'full' },
  ] };
  const personal = { ...wall, ownerId: 'one' };
  expect(tabsFor([privateView], wall)).toEqual([]);
  expect(cardsFor(privateView, wall, new Set())).toEqual([]);
  expect(cardsFor(privateView, { ...wall, ownerId: 'two' }, new Set())).toEqual([]);
  expect(cardsFor({ ...family, cards: privateView.cards }, personal, new Set())).toEqual([]);
  expect(cardsFor(privateView, personal, new Set())).toEqual(privateView.cards);
});

it('keeps the PIN on both camera placements and the installed pad requirement on the door', () => {
  const cards = inventory(snapshot, { devices: ['door', 'bolt'], cameras: ['den'], rules: false });
  const cameras = cards.flatMap(c => c.kind === 'cameras' ? c.cameras : c.kind === 'camera' ? [c.camera] : []);
  expect(cameras.map(needsPin)).toEqual([true, true]);
  expect(needsPin({})).toBe(true);
  const [door] = cards.flatMap(c => c.kind === 'door' ? [c.entrance] : []);
  if (!door) throw new Error('Missing door');
  expect(doorActions(door, false, false)).toEqual([]);
  expect(doorActions(door, true, false)).toEqual(['Unlock']);
});
