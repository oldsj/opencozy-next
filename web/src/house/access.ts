import type { Device, DoorPad } from './client';

export const accessLabels = {
  closed: 'Closed', open: 'Open', moving: 'Moving',
  off: 'Off', on: 'On', ringing: 'Ringing', unknown: 'Not known',
};
export type AccessAction = 'openGarage' | 'alarmOn' | 'alarmOff';
export type PadAction = AccessAction | 'unlock';
export type Order = { pending: boolean; action?: PadAction; entering?: boolean; retry?: boolean; problem?: string };
const goals = { openGarage: 'open', alarmOn: 'on', alarmOff: 'off', unlock: 'unlocked' };
export const retryDelay = { openGarage: 60_000, unlock: 3000, alarmOff: 3000 };

// Read a whole report afresh. A word from the other kind is not a reading.
export function accessStatus({ kind, state }: Device, available: boolean, stuck = false) {
  const reading = kind === 'garage' && (state === 'closed' || state === 'moving' || state === 'open') ? state
    : kind === 'alarm' && (state === 'off' || state === 'on' || state === 'ringing') ? state
    : 'unknown';
  const actions: AccessAction[] = [];
  if (available && kind === 'garage' && (reading === 'closed' || reading === 'unknown' || (reading === 'moving' && stuck))) {
    actions.push('openGarage');
  }
  if (available && kind === 'alarm') {
    if (reading === 'off' || reading === 'unknown') actions.push('alarmOn');
    if (reading !== 'off') actions.push('alarmOff');
  }
  return { reading, actions } as const;
}

// A ringing alarm takes priority over an earlier request to turn it on.
// Only an intentional retry can replace a request to turn it off.
export function canAsk(device: Device, action: PadAction, order?: Order, stuck = false) {
  if (!order?.pending) return true;
  if (action === 'openGarage') return stuck && !!order.retry;
  return action === 'alarmOff' && device.state === 'ringing' && (order.action === 'alarmOn' || !!order.retry);
}

type Request = {
  action: PadAction;
  stop: () => void;
  entering: (open: boolean) => void;
  report: (device: Device) => Order | undefined;
};

// A visibility hint belongs only to the request whose pad was shown.
// It is never permission to send an order, or a lock on another device.
export function padRequests(update: (name: string, order: Order) => void) {
  const current = new Map<string, Request>();
  let shown: Request | undefined;

  function start(pad: DoorPad, device: Device, action: PadAction) {
    const { name } = device;
    current.get(name)?.stop();
    const check = device.kind === 'alarm' ? 'Check the alarm.' : 'Check the door.';
    return new Promise<void>(resolve => {
      let retry: ReturnType<typeof setTimeout> | undefined;
      let deadline: ReturnType<typeof setTimeout>;
      let continuouslyRinging = device.state === 'ringing';
      let ringingReturned = false;
      let sawUnknown = false;
      const pending = { pending: true, action };
      const retryable = { ...pending, retry: true };
      function wait(ms: number) {
        clearTimeout(deadline);
        deadline = setTimeout(() => { finish('No answer. ' + check); }, ms);
      }
      function allowRetry() {
        if (action === 'alarmOn') return;
        // The reading must also qualify. A fresh tap on an already
        // unknown bolt or stalled garage starts its own wait.
        retry = setTimeout(() => {
          update(name, shown === request ? { ...retryable, entering: true } : retryable);
        }, retryDelay[action]);
      }
      const request: Request = {
        action,
        stop() {
          clearTimeout(deadline);
          clearTimeout(retry);
          if (shown === request) shown = undefined;
          current.delete(name);
          resolve();
        },
        entering(open) {
          clearTimeout(retry);
          if (!open) wait(45_000);
          // A late visibility change must not take back an offered retry.
          if (ringingReturned) {
            update(name, retryable);
          } else if (open) {
            // A forgotten hint can hide progress, but cannot block a
            // sustained unknown bolt or a garage stuck in motion.
            if (action !== 'alarmOff') allowRetry();
            update(name, { ...pending, entering: true });
          } else {
            allowRetry();
            update(name, pending);
          }
        },
        report({ state: reading, bolt }) {
          // Movement or an alarm changing modes is not confirmation. Neither is
          // "unlocked" while the bolt is still out and may miss the frame.
          if (reading === goals[action] && !bolt) {
            request.stop();
            return { pending: false };
          }
          if (action !== 'alarmOff') return;
          if (reading === 'unknown') sawUnknown = true;
          if (reading !== 'ringing') continuouslyRinging = false;
          else if (!continuouslyRinging) {
            ringingReturned = true;
            clearTimeout(retry);
            if (shown === request && !sawUnknown) return { ...retryable, entering: true };
            return retryable;
          }
        },
      };
      function finish(problem: string) {
        if (current.get(name) !== request) return;
        request.stop();
        update(name, { pending: false, problem });
      }
      current.set(name, request);
      wait(action === 'alarmOn' ? 45_000 : 180_000);
      allowRetry();
      update(name, pending);
      try {
        void pad[action](name).then(result => {
          finish({
            done: '', cancelled: '', paused: 'Try again later.', door_failed: check, device_failed: check,
            house_silent: 'No answer. ' + check, ringing: 'Check before trying again.',
          }[result]);
        }, () => { finish(check); });
      } catch {
        finish(check);
      }
    });
  }

  return {
    start,
    has: (name: string) => current.has(name),
    replace: (name: string) => { current.get(name)?.stop(); },
    visible: (name: string | undefined) => {
      const request = name ? current.get(name) : undefined;
      const next = request?.action === 'alarmOn' ? undefined : request;
      if (shown === next) return;
      const previous = shown;
      shown = next;
      previous?.entering(false);
      next?.entering(true);
    },
    report: (device: Device) => current.get(device.name)?.report(device),
    stop() {
      for (const request of current.values()) request.stop();
    },
  };
}
