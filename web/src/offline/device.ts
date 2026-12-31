// The wall and a child's page as one device: who it belongs to, whether OpenCozy can be reached, and
// the ticks still to send. It all hangs on one question, "who am I?" (`ask`): only OpenCozy's own no
// to it ends a pairing, and only its answer lets a held tick go out.
import { onlineManager, type QueryClient } from '@tanstack/react-query';

import { client, isAnswer } from '../api/client';
import { createLive, waitMs } from './live';
import { answersOf, pairingOf, read, restore, storage, write, keep, type DisplaySession, type Place, type Saved, type Tick, type Who } from './saved';

export interface DeviceState {
  /** `ended`: not paired, or no longer. */
  status: 'starting' | 'online' | 'offline' | 'ended';
  who: Who | undefined;
  /** While offline: when OpenCozy last answered, by this device's clock. */
  since: number | undefined;
  ticks: readonly Tick[];
  /** The ticks can't be sent now; otherwise they are on their way. */
  held: boolean;
  /** The server says what changes. Never on a child's page. */
  live: boolean;
}

const ANSWER_MS = 10_000; // a connection that hangs is no connection
const RECHECK_MS = 5 * 60_000;

// The wall's queries (`['display', …]`) that show a topic. Any other topic, and `resync`, is all of them.
const shownIn: Partial<Record<string, readonly string[]>> = {
  children: ['today'],
  today: ['today', 'rewards'], // rewards have no topic of their own
  tv: ['tvs'],
  calendar: ['calendar'],
  meals: ['meals'],
  home: ['home'],
  views: ['session'],
  credentials: ['session'],
};

/** Whether OpenCozy itself answered, rather than a page from something in front of it. */
async function answered(response: Response): Promise<boolean> {
  if (response.ok) return response.status === 204 || (response.headers.get('Content-Type') ?? '').includes('json');
  return isAnswer(await response.clone().json().catch(() => undefined));
}

// Only a wall may ask the one and only a child's page the other. A 403 is someone else's browser, like a
// parent's: it has to be paired.
async function ask(place: Place): Promise<{ who: Who; session?: DisplaySession } | 'ended' | 'away'> {
  const init = { signal: AbortSignal.timeout(ANSWER_MS) };
  try {
    const { data, error, response } = place === 'kid' ? await client.GET('/device/session', init) : await client.GET('/display/session', init);
    if (data) return 'child' in data ? { who: { household: data.household, child: data.child } } : { who: { household: data.household }, session: data };
    return [401, 403].includes(response.status) && isAnswer(error) ? 'ended' : 'away';
  } catch {
    return 'away';
  }
}

export type Recorded = 'pending' | 'complete';

/** Sends one tick. `away`: OpenCozy didn't answer. `later`: it did, but not about this tick. */
async function send(tick: Tick): Promise<Recorded | 'counted' | 'away' | 'later' | { refused: string }> {
  const init = { body: { day: tick.day, ...(tick.childId ? { childId: tick.childId } : {}) }, signal: AbortSignal.timeout(ANSWER_MS) };
  const header = { 'Idempotency-Key': tick.key };
  try {
    const { data, error, response } = tick.routineId
      ? await client.POST('/today/routines/{routineId}/steps/{stepId}/check', { ...init, params: { header, path: { routineId: tick.routineId, stepId: tick.itemId } } })
      : await client.POST('/today/chores/{choreId}/complete', { ...init, params: { header, path: { choreId: tick.itemId } } });
    if (response.ok) {
      // The child's part is done even when a parent still needs to approve it.
      // Only an explicit answer about the tapped chore or step can celebrate.
      if (data?.id !== (tick.routineId ?? tick.itemId)) return 'counted';
      const item = tick.routineId
        ? 'items' in data && Array.isArray(data.items) && data.items.find((i) => i.id === tick.itemId)
        : 'state' in data && data;
      return item && (item.state === 'pending' || item.state === 'complete') ? item.state : 'counted';
    }
    if (!isAnswer(error)) return 'away';
    const { code, message } = error.error;
    if (code === 'already_done') return 'counted'; // someone ticked it elsewhere
    const later = response.status >= 500 || [401, 408, 413, 429].includes(response.status) || code === 'not_started';
    return later ? 'later' : { refused: message };
  } catch {
    return 'away';
  }
}

export type Device = ReturnType<typeof createDevice>;

export function createDevice(place: Place, queryClient: QueryClient) {
  const name = storage.name(place);
  let saved = read(name);
  let state: DeviceState = { status: 'starting', who: undefined, since: undefined, ticks: [], held: false, live: false };
  const listeners = new Set<() => void>();
  let running = false;
  let writtenAt = 0;
  let checking: Promise<void> | undefined;
  let checkTimer: ReturnType<typeof setTimeout> | undefined;
  let checkTries = 0;
  let sendingAll = false;
  let sendTimer: ReturnType<typeof setTimeout> | undefined;
  let sendTries = 0;
  let counted: Tick[] = []; // still shown until the day is refetched with them in it
  // Only the original in-memory tap can celebrate. A saved tick (including another tab's)
  // never has a callback, and the first inconclusive answer retires it for good.
  const celebrations = new Map<Tick, (status: Recorded) => void>();

  const set = (change: Partial<DeviceState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };
  const save = (next: Saved | undefined) => {
    saved = write(name, next);
    writtenAt = Date.now();
  };
  const heard = () => {
    if (!saved) return;
    saved = { ...saved, reachedAt: Date.now() };
    if (Date.now() - writtenAt > RECHECK_MS) save(saved); // for "Offline since" after a power cut
  };
  const saveTicks = (ticks: Tick[]) => { if (saved) save({ ...saved, ticks }); };
  const showTicks = () => { set({ ticks: [...counted, ...(saved?.ticks ?? [])] }); };

  // Only on the wall: the contract doesn't let a child's page open it.
  const live = createLive({
    up: () => {
      set({ live: true });
      void queryClient.invalidateQueries();
    },
    down: () => {
      set({ live: false });
      void check();
    },
    heard,
    changed: (topic) => {
      if (topic === 'household' || topic === 'credentials') void check();
      for (const shown of shownIn[topic] ?? [undefined]) {
        void queryClient.invalidateQueries({ queryKey: shown ? ['display', shown] : [] });
      }
    },
  });
  const hangUp = () => {
    live.stop();
    set({ live: false });
  };

  /** Deletes the saved day and the held ticks: their pairing is over. */
  const forget = () => {
    celebrations.clear();
    hangUp();
    save(undefined);
    counted = [];
    queryClient.clear();
  };

  function here({ who, session }: { who: Who; session?: DisplaySession }) {
    const { status } = state;
    if (saved && saved.pairing !== pairingOf(who)) forget();
    if (status === 'starting') restore(queryClient, saved);
    // A restored session has only the family cards. Use the answer from
    // this pairing immediately, before mounting the board or asking the house.
    if (session) {
      const key = ['display', 'session'];
      queryClient.setQueryDefaults(key, keep);
      queryClient.setQueryData(key, session);
    }
    save({ pairing: pairingOf(who), reachedAt: Date.now(), ticks: saved?.ticks ?? [], day: { who, answers: answersOf(queryClient) } });
    set({ status: 'online', who, since: undefined });
    showTicks();
    onlineManager.setOnline(true);
    if (status === 'offline') void queryClient.invalidateQueries({}, { cancelRefetch: false });
    checkTries = 0;
    checkTimer = setTimeout(() => void check(), RECHECK_MS); // with a live connection too, so a pairing's end is never missed
    if (place === 'display') live.start();
    void sendAll();
  }

  function away() {
    celebrations.clear();
    hangUp();
    if (state.status === 'starting') restore(queryClient, saved);
    if (state.status !== 'offline') {
      if (saved) save(saved); // with the time of the last answer
      set({ status: 'offline', who: saved?.day?.who, since: saved?.reachedAt, held: true });
      showTicks();
    }
    onlineManager.setOnline(false); // the page's own requests wait instead of failing one by one
    checkTimer = setTimeout(() => void check(), waitMs(checkTries++));
  }

  function ended() {
    // The wall's session ends only when it is unpaired. A child's also runs out every day, so there the
    // ticks wait for the next session, and are deleted if that is another child's (`here`).
    const rest: Saved | undefined = place === 'kid' && saved?.ticks.length ? { pairing: saved.pairing, reachedAt: saved.reachedAt, ticks: saved.ticks } : undefined;
    forget();
    save(rest);
    set({ status: 'ended', who: undefined, since: undefined, ticks: [] });
    onlineManager.setOnline(true);
  }

  /** Asks who this is, and so also whether OpenCozy can be reached. */
  function check(): Promise<void> {
    checking ??= ask(place).then((answer) => {
      checking = undefined;
      clearTimeout(checkTimer);
      if (!running) return;
      if (answer === 'away') away();
      else if (answer === 'ended') ended();
      else here(answer);
    });
    return checking;
  }

  /** Sends what is held, oldest first, one at a time. */
  async function sendAll() {
    if (sendingAll || !running || state.status !== 'online') return;
    sendingAll = true;
    clearTimeout(sendTimer);
    let later = false;
    const recorded = new Map<Tick, Recorded>();
    for (const tick of saved?.ticks ?? []) {
      if (tick.refused !== undefined) continue;
      const answer = await send(tick);
      if (!saved?.ticks.includes(tick)) break; // its pairing ended meanwhile
      const confirmed = answer === 'pending' || answer === 'complete';
      if (confirmed) recorded.set(tick, answer);
      else celebrations.delete(tick);
      const result = confirmed ? 'counted' : answer;
      if (result === 'away' || result === 'later') {
        later = true;
        if (result === 'later') continue;
        await check();
        break;
      }
      if (result === 'counted') counted.push(tick);
      saveTicks(saved.ticks.flatMap((t) => (t !== tick ? [t] : result === 'counted' ? [] : [{ ...t, ...result }])));
    }
    if (counted.length) await queryClient.invalidateQueries({ queryKey: ['display', 'today'] });
    counted = [];
    sendingAll = false;
    set({ held: later });
    showTicks();
    sendTries = later ? sendTries + 1 : 0;
    if (later) sendTimer = setTimeout(() => void sendAll(), waitMs(sendTries));
    else if (saved?.ticks.some((t) => t.refused === undefined)) void sendAll(); // tapped meanwhile

    // Sending comes first. Feedback must never interrupt the queue or another child's turn.
    for (const [tick, status] of recorded) {
      const celebrate = celebrations.get(tick);
      celebrations.delete(tick);
      try { celebrate?.(status); } catch { /* The tick is already saved. */ }
    }
    if (later) celebrations.clear(); // taps queued behind a failed send are now held too
  }

  const recheck = () => void check();
  const wake = () => { if (document.visibilityState === 'visible') recheck(); };
  // Another tab of this browser ticked, or paired it with another household.
  const other = (e: StorageEvent) => {
    if (e.key !== name) return;
    celebrations.clear();
    saved = read(name);
    showTicks();
    if (state.who && saved?.pairing !== pairingOf(state.who)) recheck();
  };
  const watch = {
    async onResponse({ response }: { response: Response }) {
      if (!(await answered(response)) || response.status === 401) recheck();
      else {
        heard();
        if (state.status === 'offline') recheck();
      }
      return undefined;
    },
    onError() {
      recheck();
      return undefined;
    },
  };

  return {
    state: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    start: () => {
      running = true;
      client.use(watch);
      const stopSaving = queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== 'updated' || event.action.type !== 'success' || !event.query.meta?.saved) return;
        if (state.status === 'online' && saved?.day) save({ ...saved, day: { ...saved.day, answers: answersOf(queryClient) } });
      });
      window.addEventListener('online', recheck);
      window.addEventListener('offline', recheck);
      window.addEventListener('storage', other);
      document.addEventListener('visibilitychange', wake);
      recheck();
      return () => {
        running = false;
        celebrations.clear();
        live.stop();
        clearTimeout(checkTimer);
        clearTimeout(sendTimer);
        client.eject(watch);
        stopSaving();
        window.removeEventListener('online', recheck);
        window.removeEventListener('offline', recheck);
        window.removeEventListener('storage', other);
        document.removeEventListener('visibilitychange', wake);
        onlineManager.setOnline(true);
      };
    },
    /** Counts a tap: kept in the browser first, then sent as soon as OpenCozy can be reached. */
    tick: (tapped: Omit<Tick, 'key' | 'refused'>, celebrate?: (status: Recorded) => void) => {
      const same = (t: Tick) => t.itemId === tapped.itemId && t.day === tapped.day && (t.childId ?? tapped.childId) === tapped.childId;
      if (saved?.ticks.some((t) => same(t) && t.refused === undefined)) return;
      const tick = { ...tapped, key: crypto.randomUUID() };
      if (celebrate && state.status === 'online' && !state.held) celebrations.set(tick, celebrate);
      saveTicks([...(saved?.ticks ?? []).filter((t) => !same(t)), tick]);
      showTicks();
      void sendAll();
    },
    /** A parent has seen the refused ones. */
    seen: () => {
      saveTicks((saved?.ticks ?? []).filter((t) => t.refused === undefined));
      showTicks();
    },
    /** This display was just paired: nothing from before is its own. */
    paired: () => {
      forget();
      set({ status: 'starting', who: undefined, ticks: [] });
      void Promise.resolve(checking).then(recheck); // one still on its way asked without the new session
    },
  };
}
