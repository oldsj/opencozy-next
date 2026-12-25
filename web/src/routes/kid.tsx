import { useNavigate } from '@tanstack/react-router';
import { useEffect } from 'react';

import { AppFrame } from '@app/design';

import { FamilyZone } from '../offline/clock';
import { CantReach } from '../offline/notices';
import { DeviceProvider, useDevice } from '../offline/on-device';
import { TodayBoard } from './today';

// /kid: the kid view in the iPad app's web view, signed in as the device (its __Host-device
// cookie, from /device/session). Only the device's own child: their day and their rewards. Not the
// kiosk surface: that is one screen that never scrolls, and a child's day is longer than an iPad.
//
// When the session has ended (any 401: expired, unpaired, reassigned), the page goes to
// /device/expired. The app watches for that navigation and opens a fresh link; if the device
// itself is no longer paired, the app shows its own "ask an adult" screen.
export function KidPage() {
  return (
    <DeviceProvider place="kid">
      <Kid />
    </DeviceProvider>
  );
}

function Kid() {
  const navigate = useNavigate();
  const { status, who } = useDevice();
  useEffect(() => {
    if (status === 'ended') void navigate({ to: '/device/expired', replace: true });
  }, [status, navigate]);

  if (who?.child) return <FamilyZone value={who.household.timeZone}><TodayBoard key={`${who.household.id}/${who.child.id}`} household={who.household} kid={who.child} /></FamilyZone>;
  if (status === 'offline') return <CantReach />;
  return (
    <AppFrame aria-busy="true" contentClassName="grid place-content-center">
      <p className="m-0 text-muted-foreground">Getting your day…</p>
    </AppFrame>
  );
}

// /device/expired: the one-time link was used or too old. The app sees this page and makes a
// new link, so it stays quiet.
export function DeviceExpiredPage() {
  return (
    <AppFrame contentClassName="grid place-content-center">
      <p className="m-0 text-muted-foreground">One moment…</p>
    </AppFrame>
  );
}
