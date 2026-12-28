// The existing bridge is also present in older versions. Wait for an explicit
// response before handing any page navigation to the host.
type Bridge = { webkit?: { messageHandlers?: { opencozy?: { postMessage(message: unknown): void } } } };

type Message =
  | { type: 'screenTimeChanged' | 'openMore' | 'openNotifications' }
  | { type: 'navigation'; count: number; rail: boolean; active?: false };

function post(message: Message, w: Bridge = window as Bridge) {
  try {
    w.webkit?.messageHandlers?.opencozy?.postMessage(message);
  } catch {
    // No host. Keep the web controls. Screen time also syncs on push and on a timer.
  }
}

export function screenTimeChanged(w: Bridge = window as Bridge) {
  post({ type: 'screenTimeChanged' }, w);
}

export function showNativeControl(type: 'openNotifications' | 'openMore') {
  post({ type });
}

export function reportNavigation(count: number, rail: boolean) {
  post({ type: 'navigation', count: Math.min(count, 9999), rail });
}

export type NavigationOwner = 'toolbar' | 'rail';

export function listenForNavigation(
  receive: (command: NavigationOwner | 'openInbox' | 'openMenu') => void,
) {
  if (!(window as Bridge).webkit?.messageHandlers?.opencozy || window !== window.top) return;
  const handle = (event: Event) => {
    if (!(event instanceof CustomEvent)) return;
    const command: unknown = event.detail;
    if (command === 'toolbar' || command === 'rail' || command === 'openInbox' || command === 'openMenu') receive(command);
  };
  window.addEventListener('opencozy', handle);
  return () => {
    window.removeEventListener('opencozy', handle);
    // The signed-in shell can disappear without a new document (for example on logout).
    post({ type: 'navigation', count: 0, rail: false, active: false });
  };
}
