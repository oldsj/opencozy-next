import { useQueryClient } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useMemo, useState, useSyncExternalStore, type ReactNode } from 'react';

import { createDevice, type Device, type DeviceState } from './device';
import type { Place } from './saved';

type OnDevice = DeviceState & Pick<Device, 'tick' | 'seen' | 'paired'>;
const Current = createContext<OnDevice | null>(null);

/** Around the wall or a child's page: one device, for as long as the page is open. */
export function DeviceProvider({ place, children }: { place: Place; children: ReactNode }) {
  const queryClient = useQueryClient();
  const [device] = useState(() => createDevice(place, queryClient));
  useEffect(() => device.start(), [device]);
  const state = useSyncExternalStore(device.subscribe, device.state);
  const value = useMemo(() => ({ ...device, ...state }), [device, state]);
  return <Current value={value}>{children}</Current>;
}

export function useDevice(): OnDevice {
  const device = useContext(Current);
  if (!device) throw new Error('useDevice needs a DeviceProvider');
  return device;
}

/** Whether what needs OpenCozy has to wait. Always false on the adults' pages. */
export const useOffline = () => useContext(Current)?.status === 'offline';
