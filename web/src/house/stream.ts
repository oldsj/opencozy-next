// The only request made before loading Home carries no house information.
// Until a house has answered, an ordinary HTTP response rules this address
// out for the life of the page, unless it only says "not now".
export type Send = (path: string, init: RequestInit) => Promise<Response>;
export const here: Send = (path, init) => globalThis.fetch(path, init);
export const quietMs = 40_000;
/** The house's program puts this on each of its answers (house-agent/src/http.rs). */
export const houseMark = 'x-opencozy-house';
export const retryMs = 2500;
/** 2.5 seconds after the first miss, then twice as long each time, up to half a minute. */
export const waitFor = (misses: number) => Math.min(30_000, retryMs * 2 ** misses);
const absent = new WeakSet<Send>();

export async function openStream(send: Send, controller: AbortController, known = false) {
  if (!known && absent.has(send)) return;
  const response = await send('/house/changes', {
    signal: controller.signal, mode: 'same-origin', redirect: 'manual', cache: 'no-store',
  });
  if (controller.signal.aborted) return;
  if (response.ok && response.body && /^text\/event-stream\s*(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
    return response;
  }
  controller.abort();
  if (known || response.status === 429 || response.status >= 500) throw new Error('No stream now');
  absent.add(send);
}

export interface Stream {
  controller: AbortController;
  response: Response;
  started: number;
}

// Pass the open connection on to the reader, including any bytes that
// arrived while loading the chunk. Never open a second stream to probe.
export function discover(send: Send, ready: (stream: Stream) => Promise<void>, unavailable?: () => void) {
  let active: AbortController | undefined;
  let timer: ReturnType<typeof setTimeout>;
  let misses = 0;
  async function attempt() {
    const controller = new AbortController();
    active = controller;
    const started = Date.now();
    timer = setTimeout(() => { controller.abort(); }, quietMs);
    try {
      const response = await openStream(send, controller);
      clearTimeout(timer);
      if (active !== controller) return;
      if (response) await ready({ controller, response, started });
      else unavailable?.();
    } catch {
      controller.abort();
      clearTimeout(timer);
      if (active === controller) {
        unavailable?.();
        timer = setTimeout(() => void attempt(), waitFor(misses++));
      }
    }
  }
  // A transient mount (including StrictMode's) hasn't acquired a stream.
  timer = setTimeout(() => void attempt());
  return () => {
    clearTimeout(timer);
    active?.abort();
    active = undefined;
  };
}
