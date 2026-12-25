import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';

import { createDevice, type Device, type DeviceState } from './device';
import type { Place } from './saved';

type OnDevice = DeviceState & Pick<Device, 'tick' | 'seen' | 'paired'> & { place: Place };
const Current = createContext<OnDevice | null>(null);

/** Around the wall or a child's page: one device, for as long as the page is open. */
export function DeviceProvider({ place, children }: { place: Place; children: ReactNode }) {
  const queryClient = useQueryClient();
  const [device] = useState(() => createDevice(place, queryClient));
  useEffect(() => device.start(), [device]);
  const state = useSyncExternalStore(device.subscribe, device.state);
  const value = useMemo(() => ({ ...device, ...state, place }), [device, state, place]);
  return <Current value={value}>{children}</Current>;
}

export function useDevice(): OnDevice {
  const device = useContext(Current);
  if (!device) throw new Error('useDevice needs a DeviceProvider');
  return device;
}

/**
 * How often a query on the wall or a child's page asks again. The wall hears what changes, so it asks
 * only while it can't hear, or after an error, and not more than once a minute.
 */
export function usePoll(ms: number) {
  const { place, live } = useDevice();
  return (query: { state: { status: string } }) => {
    if (place === 'kid') return ms;
    return live && query.state.status !== 'error' ? false : Math.max(ms, 60_000);
  };
}

/** Whether what needs OpenCozy has to wait. Always false on the adults' pages. */
export const useOffline = () => useContext(Current)?.status === 'offline';
