import { createContext, useContext, useLayoutEffect, useState, useSyncExternalStore, type ReactNode } from 'react';

import { discover, here, type Send } from './house/stream';
import type { connect } from './house/connected';
import type { DoorPad } from './house/client';
import type { LoadPicture } from './house/frames';

export type Personal = 'tasks' | 'hours' | 'training';

// Today only the click-through has the house's private card list, the
// installed controls or a source for an individual parent's cards.
export interface Source {
  send?: Send;
  /** Opaque card ID to local inventory key, for this screen only. */
  catalog?: ReadonlyMap<string, string>;
  loadPicture?: LoadPicture;
  pad?: DoorPad;
  padFor?: string | undefined;
  /** A parent can add these kinds in a personal view. No personal data. */
  personalKinds?: readonly Personal[];
  /** Only provide content on the verified owner's display. */
  office?: Partial<Record<Personal, ReactNode>>;
}
export const HomeSource = createContext<Source>({});

type Connection = ReturnType<typeof connect>;
const Current = createContext<ReturnType<Connection['parts']> | undefined>(undefined);
export const useLocalHome = () => useContext(Current);

const Checking = createContext(false);
export const useCheckingHome = () => useContext(Checking);

const subscribe = () => () => undefined;
const empty = () => undefined;

// Keep the family mounted during discovery and while offline. No query,
// browser storage or service worker is involved in delivering house state.
export function LocalHome({ enabled, children }: { enabled: boolean; children: ReactNode }) {
  const source = useContext(HomeSource);
  const send = source.send ?? here;
  const [connection, set] = useState<Connection>();
  const [checking, check] = useState(true);
  useLayoutEffect(() => {
    if (!enabled) return;
    let stop: (() => void) | undefined;
    const cancel = discover(send, async stream => {
      const before = Date.now();
      const { connect } = await import('./house/connected');
      if (stream.controller.signal.aborted) return;
      // What waited in the stream meanwhile would look current. Ask anew.
      if (Date.now() - before > 5000) throw new Error('Home took too long to load');
      const next = connect(send, stream, source.loadPicture);
      stop = next.stop;
      set(next);
    }, () => { check(false); });
    return () => { cancel(); stop?.(); set(undefined); check(true); };
  }, [enabled, send, source.loadPicture]);
  const house = enabled ? connection?.house : undefined;
  useLayoutEffect(() => { house?.padVisible(source.padFor); }, [house, source.padFor]);
  const view = useSyncExternalStore(house?.subscribe ?? subscribe, house?.read ?? empty);
  return (
    <Checking value={enabled && checking && !connection}>
      <Current value={view && connection?.parts(view, source)}>{children}</Current>
    </Checking>
  );
}
