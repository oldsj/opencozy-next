import type { ReactElement } from 'react';
import type { Camera } from './client';

export const lifetime = 5000;

// Bound the age from the start of the request. A slow response never buys
// another five seconds, and moving the clock back cannot make a frame live.
export function fresh(at: number | null, now: number) {
  return at !== null && now >= at && now - at < lifetime;
}

export type Source = Pick<Camera, 'name' | 'label'> & { approved?: boolean };
type Picture = ReactElement | { image: ImageBitmap; title: string };
export type LoadPicture = (camera: Source, at: number, signal: AbortSignal) => Promise<Picture>;
interface Frame { at: number | null; picture: Picture | null }
const empty: Frame = { at: null, picture: null };

// One request and one deadline per camera. The grid can stay mounted behind
// the open camera, sharing its frames without starting a second poller.
function feed(camera: Source, load: LoadPicture, stagger: number) {
  const watchers = new Map<() => void, boolean>();
  let current = empty;
  let missing = empty;
  let next: ReturnType<typeof setTimeout>;
  let expiry: ReturnType<typeof setTimeout>;
  let request: AbortController | undefined;
  let started = 0;
  const interval = () => Array.from(watchers.values()).some(Boolean) ? 1000 : 4000;
  const visible = () => watchers.size > 0 && !document.hidden;

  function publish(frame: Frame) {
    current = frame;
    missing = frame.picture ? { at: frame.at, picture: null } : frame;
    for (const changed of watchers.keys()) changed();
  }

  function clear() {
    clearTimeout(expiry);
    publish(missing);
  }

  function schedule(delay: number) {
    clearTimeout(next);
    if (!request && visible()) next = setTimeout(() => { void take(); }, delay);
  }

  async function take() {
    if (request || !visible()) return;
    const controller = new AbortController();
    request = controller;
    const at = Date.now();
    started = at;
    const deadline = setTimeout(() => {
      if (request !== controller) return;
      controller.abort();
      request = undefined;
      clear();
      schedule(0);
    }, lifetime);
    try {
      const picture = await load(camera, at, controller.signal);
      if (controller.signal.aborted || !visible()) return;
      const now = Date.now();
      if (fresh(at, now)) {
        clearTimeout(expiry);
        expiry = setTimeout(clear, at + lifetime - now);
        publish({ at, picture });
      } else clear();
    } catch {
      if (!controller.signal.aborted) clear();
    } finally {
      clearTimeout(deadline);
      if (request === controller) {
        request = undefined;
        schedule(Math.max(0, interval() - (Date.now() - at)));
      }
    }
  }

  function stop() {
    clearTimeout(next);
    clearTimeout(expiry);
    request?.abort();
    request = undefined;
    publish(empty);
  }
  function visibility() {
    if (document.hidden) stop();
    else schedule(stagger);
  }

  return {
    // A suspended WebView can render before it runs an overdue expiry timer.
    read: () => fresh(current.at, Date.now()) ? current : missing,
    watch(changed: () => void, live: boolean) {
      watchers.set(changed, live);
      if (watchers.size === 1) {
        document.addEventListener('visibilitychange', visibility);
        schedule(stagger);
      } else if (live) schedule(Math.max(0, started + interval() - Date.now()));
      return () => {
        watchers.delete(changed);
        if (watchers.size) return false;
        document.removeEventListener('visibilitychange', visibility);
        stop();
        return true;
      };
    },
  };
}

export function createPlayer(load: LoadPicture) {
  const active = new Map<string, ReturnType<typeof feed>>();
  return {
    read: (name: string) => active.get(name)?.read() ?? empty,
    watch(camera: Source, live: boolean, stagger: number, changed: () => void) {
      let source = active.get(camera.name);
      if (!source) {
        source = feed(camera, load, stagger);
        active.set(camera.name, source);
      }
      const leave = source.watch(changed, live);
      return () => { if (leave()) active.delete(camera.name); };
    },
  };
}
