import { createContext, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react';
import { browserPad, createHouse, type DoorPad, type House, type Send } from './client';
import { createPlayer, type LoadPicture } from './frames';

type Service = { house: House; view: ReturnType<House['read']>; pad: DoorPad; player: ReturnType<typeof createPlayer> };
const Current = createContext<Service | null>(null);

export function HouseProvider({ send, pad = browserPad, loadPicture, children }: {
  send?: Send; pad?: DoorPad; loadPicture: LoadPicture; children: ReactNode;
}) {
  const [house] = useState(() => createHouse(send));
  const [player] = useState(() => createPlayer(loadPicture));
  useEffect(() => house.start(), [house]);
  const view = useSyncExternalStore(house.subscribe, house.read);
  return <Current value={{ house, view, pad, player }}>{children}</Current>;
}

export function useHouse() {
  const state = useContext(Current);
  if (!state) throw new Error('Home needs a HouseProvider');
  return state;
}

export function time(iso: string) {
  const when = new Date(iso);
  return when.toLocaleTimeString('en-US', {
    hour: 'numeric', minute: '2-digit',
    ...(when.toDateString() !== new Date().toDateString() && { weekday: 'short' }),
  });
}

export function unreachable(since: string | null) {
  return since ? 'No word from the house since ' + time(since) : 'Checking the house…';
}
