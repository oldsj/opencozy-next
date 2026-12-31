import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Sheet } from '@app/design';
import { demoFetch, DemoSocket, setOffline } from '../../demo/api';
import { household } from '../../demo/family';
import { client } from '../../src/api/client';
import { pairingOf, read, storage, write } from '../../src/offline/saved';
import { DisplayPage } from '../../src/routes/display';
import { HouseProvider } from '../src/house';
import { browserPad } from '../src/client';
import { agent, clock } from './cottage';
import { loadDrawing } from './Picture';
import { Office } from './Office';
import { useDemoPad } from './Pad';
import { Phone } from './phone';
import { Preview, type Options } from './preview';
import { WallDisplay } from './wall';
import { discoverDoor } from './view-state';
import './demo.css';

const key = 'home-tab:practice-wall:' + crypto.randomUUID();
household.name = 'Tide Cottage';
storage.name = () => key;
globalThis.fetch = demoFetch;
globalThis.WebSocket = DemoSocket as unknown as typeof WebSocket;

// Stage the saved day for a first visit with the internet already down. Then let
// the real display restore it and hold ticks until the made-up family is back.
async function savedDay() {
  const saved = read(key);
  // Allow for the real board's clock correction at the minute boundary.
  const reachedAt = Date.parse(clock(10)) + 30_000;
  if (saved?.day && saved.pairing === household.id) {
    write(key, { ...saved, reachedAt });
    return;
  }
  const [session, today, tvs, meals] = await Promise.all([
    client.GET('/display/session'), client.GET('/today'), client.GET('/tvs/display'), client.GET('/meals'),
  ]);
  const who = { household };
  const values = { session: session.data, today: today.data, tvs: { ...tvs.data, skew: 0 }, meals: meals.data };
  write(key, {
    pairing: pairingOf(who), reachedAt, ticks: [],
    day: { who, answers: Object.entries(values).map(([name, data]) => ({ key: ['display', name], data, at: Date.now() })) },
  });
}

function Family({ options, switchPlace }: { options: Options; switchPlace: () => void }) {
  const { place, state, away } = options;
  const wall = place === 'wall';
  const enabled = state !== 'none';
  const offline = state === 'offline';
  const [ready, readyWall] = useState(!wall || !offline);
  const [query] = useState(() => new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { networkMode: 'always' } },
  }));
  const { pad, view, cancel, askToEdit, editing, padFor } = useDemoPad();
  const quiet = state === 'silent' || (offline && away && !wall && place !== 'office');
  useEffect(() => {
    let active = true;
    setOffline(false);
    if (wall && offline) {
      void savedDay().then(() => {
        if (!active) return;
        setOffline(true);
        readyWall(true);
      });
    }
    return () => { active = false; setOffline(false); };
  }, [wall, offline]);
  useEffect(() => {
    agent.silent(quiet);
    if (quiet && view && !editing && !padFor) cancel();
  }, [quiet, view, cancel, editing, padFor]);
  if (!ready) return null;
  const plain = options.browser;
  return (
    <QueryClientProvider client={query}>
      <HouseProvider send={agent.send} loadPicture={loadDrawing} pad={plain ? browserPad : pad} padFor={padFor}>
        {wall ? (
          <WallDisplay enabled={enabled} askToEdit={plain ? undefined : askToEdit} pad={view} cancel={cancel}>
            <DisplayPage />
          </WallDisplay>
        ) : place === 'office' ? <>
          <Office absent={!enabled} offline={offline} />
          {view && <Sheet title="Parent PIN" open onClose={cancel} className="wall-pad">{view}</Sheet>}
        </>
          : <Phone enabled={enabled} offline={offline} away={away} switchPlace={switchPlace} pad={view} cancel={cancel} />}
      </HouseProvider>
    </QueryClientProvider>
  );
}

function Screen() {
  const [options, set] = useState<Options>();
  useEffect(() => {
    let last: Options | undefined;
    function update(event: MessageEvent<Options | null>) {
      if (event.source !== parent || parent === window) return;
      if (event.origin !== location.origin && !(location.protocol === 'file:' && event.origin === 'null')) return;
      if (!event.data?.place) return;
      const next = event.data;
      if (next.fail && next.fail !== last?.fail) agent.failNext();
      if (next.ring && next.ring !== last?.ring) agent.ring();
      if (next.stall && next.stall !== last?.stall) agent.stall();
      if (next.door && next.door !== last?.door) agent.door(next.door);
      if (next.second !== last?.second) {
        agent.secondDoor(next.second);
        if (next.second) discoverDoor();
      }
      document.documentElement.dataset.frozen = String(next.frozen);
      document.documentElement.dataset.theme = next.dark ? 'dark' : 'light';
      document.documentElement.dataset.preview = next.real ? 'real' : next.place;
      last = next;
      set(next);
    }
    window.addEventListener('message', update);
    parent.postMessage('ready', '*');
    return () => { window.removeEventListener('message', update); };
  }, []);
  if (!options) return null;
  const { state, place, browser } = options;
  const device = place === 'wall' || place === 'office' ? place : 'phone';
  const id = [device, state === 'none', device === 'wall' && state === 'offline', browser].join('-');
  return <Family key={id} options={options} switchPlace={() => { parent.postMessage('switch-place', '*'); }} />;
}

const root = document.getElementById('root');
if (!root) throw new Error('Missing page');
const screen = new URLSearchParams(location.search).has('screen');
if (screen) window.addEventListener('pagehide', event => { if (!event.persisted) write(key, undefined); });
createRoot(root).render(screen ? <Screen /> : <Preview />);
