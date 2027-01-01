import { AppFrame, Button, ConnectionBanner, EmptyState, Notice } from '@app/design';

import { APP_NAME } from '../app-name';
import { timeOrDay, weekday } from './clock';
import { useDevice } from './on-device';

/**
 * Above the wall's board and a child's list: since when OpenCozy can't be reached, and the ticks it
 * refused. `now` is the household's time, `skew` how far that is ahead of this device's clock.
 */
export function DeviceNotices({ now, skew, timeZone }: { now: number; skew: number; timeZone: string }) {
  const { status, since, ticks, seen } = useDevice();
  const refused = ticks.filter((t) => t.refused !== undefined);
  const waiting = ticks.length - refused.length;
  return (
    <>
      {status === 'offline' && (
        <ConnectionBanner app={APP_NAME} status="offline" lastUpdated={since === undefined ? undefined : timeOrDay(since + skew, now, timeZone)}>
          {waiting > 0 ? `${waiting === 1 ? '1 tick is' : `${String(waiting)} ticks are`} saved and will be sent. Everything else waits until ${APP_NAME} is back.` : undefined}
        </ConnectionBanner>
      )}
      {refused.length > 0 && (
        <Notice
          tone="attention"
          title={refused.length === 1 ? 'One tick didn’t count. Show a parent.' : `${String(refused.length)} ticks didn’t count. Show a parent.`}
          actions={<Button onClick={seen}>A parent has seen this</Button>}
        >
          {refused.map((t) => (
            <p key={t.key} className="m-0">{t.childName}, {weekday(t.day)}: {t.title}. {t.refused}</p>
          ))}
        </Notice>
      )}
    </>
  );
}

/** In place of a list that is over: midnight passed, and today's hasn't arrived. */
export function NoListYet() {
  return <EmptyState title="Today’s list isn’t here yet" description={`A new day has started. Its list shows as soon as ${APP_NAME} is back.`} />;
}

/** Nothing saved to show, and no answer. */
export function CantReach() {
  return (
    <AppFrame contentClassName="grid place-content-center">
      <EmptyState title={`Can’t reach ${APP_NAME}`} description="It keeps trying by itself." />
    </AppFrame>
  );
}
