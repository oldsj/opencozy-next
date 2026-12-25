// Live updates (GET /api/live). The server says what changed, never what it is, and the wall fetches
// that again. Its end of the socket sleeps in between. A `ping` every 30 seconds is how a dead
// connection is noticed: Cloudflare answers it with `pong` by itself, so nothing wakes up for it.

const PING_MS = 30_000;
const PONG_MS = 10_000;

/** Growing waits, from 2 seconds to a minute, each cut by up to half so displays don't try in step. */
export const waitMs = (tries: number) => Math.min(60_000, 2_000 * 2 ** tries) * (0.5 + Math.random() / 2);

/** What a message names. One that can't be read may have been about anything. */
function topicOf(message: unknown): string {
  try {
    const { topic } = JSON.parse(String(message)) as { topic?: unknown };
    return typeof topic === 'string' ? topic : 'resync';
  } catch {
    return 'resync';
  }
}

export function createLive(on: {
  /** A new connection answered. What changed while there was none was missed. */
  up: () => void;
  down: () => void;
  /** Every pong. */
  heard: () => void;
  changed: (topic: string) => void;
}) {
  let running = false;
  let up = false;
  let tries = 0;
  let socket: WebSocket | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const next = (ms: number, what: () => void) => {
    clearTimeout(timer);
    timer = setTimeout(what, ms);
  };

  function connect() {
    socket = new WebSocket(`${window.location.origin.replace(/^http/, 'ws')}/api/live`);
    socket.onopen = ping;
    socket.onclose = lost;
    socket.onmessage = ({ data }) => {
      if (data !== 'pong') {
        on.changed(topicOf(data));
        return;
      }
      next(PING_MS, ping);
      tries = 0;
      on.heard();
      if (!up) {
        up = true;
        on.up();
      }
    };
    next(PONG_MS, lost);
  }

  function ping() {
    socket?.send('ping');
    next(PONG_MS, lost);
  }

  // Doesn't wait for the close to be answered: a dead connection never answers.
  function drop() {
    clearTimeout(timer);
    if (socket) {
      socket.onopen = socket.onclose = socket.onmessage = null;
      socket.close();
      socket = undefined;
    }
    up = false;
  }

  function lost() {
    const was = up;
    drop();
    next(waitMs(tries++), connect);
    if (was) on.down();
  }

  return {
    start: () => {
      if (running) return;
      running = true;
      tries = 0;
      connect();
    },
    stop: () => {
      running = false;
      drop();
    },
  };
}
