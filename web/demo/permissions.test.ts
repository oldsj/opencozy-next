import { expect, it } from 'vitest';
import { inventory } from '../src/house/catalog';
import { needsPin, type Snapshot } from '../src/house/client';
import { doorActions } from '../src/house/doors';
import type { Display } from '../src/api/client';
import type { View } from '../src/routes/views';
import { localCard } from '../src/routes/view-cards';
import { pagesFor } from './pages';

const wall: Display = { id: 'wall', name: 'Wall', viewIds: ['v1'], scopes: ['today', 'home'], createdAt: '', expiresAt: '' };
function cardsFor(view: View, display: Display, available: Set<string>) {
  const list = new Map([...available].map(id => [id, true]));
  return pagesFor(display, [view], 'one').flatMap(p => p.cards.filter(c => c.kind !== 'house' || localCard(c, display.scopes, list)));
}
const family: View = { mine: false, id: 'v1', name: 'Today', version: 1, cards: [
  { kind: 'today', size: 'full' }, { kind: 'tvs', size: 'half' },
  { kind: 'house', houseCardId: 'h1', size: 'half' }, { kind: 'house', houseCardId: 'h2', size: 'full' },
] };
const snapshot: Snapshot = {
  house: 'connected', since: null, rooms: ['Deck'],
  devices: [
    { kind: 'door', name: 'door', room: 'Deck', state: 'closed' },
    { kind: 'lock', name: 'bolt', room: 'Deck', state: 'locked', door: 'door' },
    { kind: 'fan', name: 'fan', room: 'Deck', state: { on: false } },
    { kind: 'light', name: 'lamp', room: 'Deck', state: { on: true } },
  ],
  cameras: [
    { name: 'gate', label: 'Gate', needs_pin: false, moved_at: null },
    { name: 'den', label: 'Den', needs_pin: true, moved_at: null },
  ],
  catalog: [
    { id: 'b', is: 'device', name: 'bolt' }, { id: 'd', is: 'device', name: 'door' }, { id: 'f', is: 'device', name: 'fan' },
    { id: 'r', is: 'room', name: 'Deck' }, { id: 'n', is: 'camera', name: 'den' }, { id: 'c', is: 'cameras' },
    { id: 'g', is: 'group', label: 'Deck', devices: ['fan', 'bolt', 'absent'] },
  ],
};

it('keeps the display scopes, assigned tabs and local list in force even for saved cards', () => {
  expect(cardsFor(family, wall, new Set(['h1']))).toEqual([family.cards[0], family.cards[2]]);
  expect(cardsFor(family, { ...wall, scopes: ['today'] }, new Set(['h1']))).toEqual([family.cards[0]]);
  expect(cardsFor(family, { ...wall, viewIds: [] }, new Set(['h1']))).toEqual([]);
  // What the house leaves out for this screen is nowhere, whatever ID a page has.
  const { catalog, choices, items } = inventory({
    ...snapshot, devices: snapshot.devices.filter(d => d.name === 'fan'), cameras: snapshot.cameras.filter(c => c.name === 'gate'),
  });
  expect([...catalog.keys()]).toEqual(['f', 'r', 'c', 'g']);
  expect(choices).toEqual(['c', 'r', 'g', 'f']);
  expect(items.map(c => c.key)).toEqual(['cameras', 'room-Deck']);
  for (const item of catalog.values()) {
    if ('devices' in item) expect(item.devices.map(d => d.name)).toEqual(['fan']);
    if (item.kind === 'cameras') expect(item.cameras.map(c => c.name)).toEqual(['gate']);
  }
});

it('requires the same personal owner on the view, card and screen', () => {
  const privateView: View = { ...family, mine: true, cards: [
    { kind: 'training', size: 'full' },
  ] };
  const personal = { ...wall, owner: { id: 'one', name: 'Sam' } };
  expect(pagesFor(wall, [privateView], 'one')).toEqual([]);
  expect(cardsFor(privateView, wall, new Set())).toEqual([]);
  expect(cardsFor(privateView, { ...wall, owner: { id: 'two', name: 'Alex' } }, new Set())).toEqual([]);
  expect(cardsFor({ ...family, cards: privateView.cards }, personal, new Set())).toEqual([]);
  expect(cardsFor(privateView, personal, new Set())).toEqual(privateView.cards);
});

it('keeps the PIN on both camera placements and the installed pad requirement on the door', () => {
  const { catalog, choices } = inventory({ ...snapshot, cameras: snapshot.cameras.filter(c => c.name === 'den') });
  const cards = [...catalog.values()];
  const cameras = cards.flatMap(c => c.kind === 'cameras' ? c.cameras : c.kind === 'camera' ? [c.camera] : []);
  expect(cameras.map(needsPin)).toEqual([true, true]);
  expect(needsPin({})).toBe(true);
  // The lock's card and the sensor's are the same whole door, and it is offered once.
  const [door, same] = cards.flatMap(c => c.kind === 'door' ? [c.entrance] : []);
  if (!door) throw new Error('Missing door');
  expect(same).toBe(door);
  expect(choices).not.toContain('d');
  expect(doorActions(door, false, false)).toEqual([]);
  expect(doorActions(door, true, false)).toEqual(['Unlock']);
});
