// The only request made before loading Home carries no house information.
// An ordinary HTTP response rules this address out for the life of the page.
export type Send = (path: string, init: RequestInit) => Promise<Response>;
export const here: Send = (path, init) => globalThis.fetch(path, init);
export const quietMs = 40_000;
export const retryMs = 2500;
const absent = new WeakSet<Send>();

export async function openStream(send: Send, controller: AbortController) {
  if (absent.has(send)) return;
  const response = await send('/house/changes', {
    signal: controller.signal, mode: 'same-origin', redirect: 'manual', cache: 'no-store',
  });
  if (controller.signal.aborted) return;
  if (response.ok && response.body && /^text\/event-stream\s*(?:;|$)/i.test(response.headers.get('content-type') ?? '')) {
    return response;
  }
  absent.add(send);
  controller.abort();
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
        timer = setTimeout(() => void attempt(), retryMs);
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
