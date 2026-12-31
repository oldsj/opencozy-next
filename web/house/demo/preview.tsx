import { useEffect, useRef, useState } from 'react';
import { Button, ButtonLink, Checkbox, PageHeader, Widget } from '@app/design';
import { ArrowLeft, Monitor, RotateCcw, Smartphone, Tablet, TabletSmartphone } from 'lucide-react';
import { doorStates, type DoorState } from './cottage';
import { Drawing } from './Picture';

const places = {
  closed: { width: 466, height: 678, title: 'Phone closed', icon: Smartphone },
  open: { width: 669, height: 951, title: 'Phone open', icon: TabletSmartphone },
  wide: { width: 951, height: 669, title: 'Sideways', icon: Tablet },
  wall: { width: 1080, height: 1920, title: 'Family wall', icon: Tablet },
  office: { width: 1920, height: 1080, title: 'Office', icon: Monitor },
};
const states = { connected: 'Connected', none: 'No smart home', offline: 'Internet down', silent: 'House silent' };
type Place = keyof typeof places;
type State = keyof typeof states;
export interface Options {
  place: Place; state: State; real: boolean; dark: boolean; away: boolean; browser: boolean;
  door?: DoorState; fail?: number; ring?: number; stall?: number;
  second: boolean; frozen: boolean;
}

function options(): Options {
  const query = new URLSearchParams(location.search);
  const place = query.get('place') ?? '';
  const state = query.get('state') ?? '';
  return {
    place: Object.hasOwn(places, place) ? place as Place : 'closed',
    state: Object.hasOwn(states, state) ? state as State : 'connected',
    real: query.has('real'), dark: query.has('dark') || (!query.has('light') && matchMedia('(prefers-color-scheme: dark)').matches),
    away: query.has('away'), browser: query.has('browser'),
    second: query.has('second'), frozen: query.has('frozen'),
  };
}

function Picker({ state, update }: { state: State; update: (state: State) => void }) {
  return <select aria-label="Connection" value={state} onChange={e => { update(e.target.value as State); }}>
    {Object.entries(states).map(([id, text]) => <option key={id} value={id}>{text}</option>)}
  </select>;
}

export function Preview() {
  const [current, choose] = useState(options);
  const [start, landing] = useState(!new URLSearchParams(location.search).has('place'));
  const frame = useRef<HTMLIFrameElement>(null);
  const { state, place, real, dark, away, browser } = current;
  const { width, height, title } = places[place];
  function address(next: Options) {
    const params = new URLSearchParams({ place: next.place, state: next.state });
    params.set(next.dark ? 'dark' : 'light', '1');
    if (next.real) params.set('real', '1');
    if (next.away) params.set('away', '1');
    if (next.browser) params.set('browser', '1');
    if (next.second) params.set('second', '1');
    if (next.frozen) params.set('frozen', '1');
    return '?' + params.toString();
  }
  function go(patch: Partial<Options>, menu = false) {
    const next = { ...current, ...patch };
    if (menu !== start || real !== next.real) history.pushState(null, '', menu ? location.pathname : address(next));
    else if (!menu) history.replaceState(null, '', address(next));
    choose(next);
    landing(menu);
  }
  useEffect(() => {
    function back() {
      choose(options());
      landing(!new URLSearchParams(location.search).has('place'));
    }
    window.addEventListener('popstate', back);
    return () => { window.removeEventListener('popstate', back); };
  }, []);
  useEffect(() => {
    document.documentElement.dataset.theme = current.dark ? 'dark' : 'light';
    function ready(event: MessageEvent) {
      const child = frame.current?.contentWindow;
      if (!child || event.source !== child) return;
      if (event.data === 'ready') child.postMessage(current, '*');
      if (event.data === 'switch-place') {
        const next = { ...current, away: !current.away };
        history.replaceState(null, '', address(next));
        choose(next);
      }
    }
    window.addEventListener('message', ready);
    frame.current?.contentWindow?.postMessage(current, '*');
    return () => { window.removeEventListener('message', ready); };
  }, [current]);
  const reset = <Button variant="quiet" onClick={() => { location.replace(new URL(location.pathname, location.href)); }}><RotateCcw size={18} />Start again</Button>;
  const picker = <Picker state={state} update={value => { go({ state: value }, start); }} />;
  return <>
    {start && <main className="launcher house-stack">
      <PageHeader title="Any card on any page" description="On the phone, open Home and tap “Show on Today” on the front door. Then open the family wall. To move cards there, tap Edit. The practice PIN is 271828." />
      <Widget title="Tide Cottage" action={picker}>
        <div className="house-stack">
          <div className="house-picture"><Drawing camera={{ name: 'garden-gate', label: 'Garden gate' }} live={false} /></div>
          <div className="place-links">
            {Object.entries(places).filter(([id]) => id !== 'wide').map(([id, p]) => (
              <ButtonLink key={id} href={address({ ...current, place: id as Place })} onClick={e => {
                e.preventDefault(); go({ place: id as Place, real: false });
              }}><p.icon size={20} />{p.title}</ButtonLink>
            ))}
          </div>
          <Checkbox label="Dark theme" checked={dark} onChange={() => { go({ dark: !dark }, true); }} />
          {reset}
        </div>
      </Widget>
      <h2>Also on other dashboards</h2>
      <p>Any dashboard can show OpenCozy chores and points in its own style.</p>
      <div className="other-board" role="img" aria-label="Another dashboard with Abby’s chores and points">
        <b>Family · Today</b><div><span>Water the plants<br />Empty the dishwasher</span><span>Abby<br /><b>42 points</b></span></div>
      </div>
      <p className="house-meta">Mock-up. The house, the people and the pictures are made up.</p>
    </main>}
    <div className="viewer" hidden={start}>
      {!real && <div className="toolbar">
        <Button variant="quiet" aria-label="All screens" onClick={() => { go({}, true); }}><ArrowLeft size={20} /></Button>
        <select aria-label="Screen" value={place} onChange={e => { go({ place: e.target.value as Place }); }}>
          {Object.entries(places).map(([id, p]) => <option key={id} value={id}>{p.title}</option>)}
        </select>
        {picker}
        <Button variant="quiet" onClick={() => { go({ real: true }); }}>Real size</Button>
        <details><summary>Try more</summary>
          <div className="house-stack">
            <Checkbox label="Dark theme" checked={dark} onChange={() => { go({ dark: !dark }); }} />
            <Checkbox label="Plain browser" checked={browser} onChange={() => { go({ browser: !browser }); }} />
            <Checkbox label="Freeze garden gate camera" checked={current.frozen} onChange={() => { go({ frozen: !current.frozen }); }} />
            <Checkbox label="Second door" checked={current.second} onChange={() => { go({ second: !current.second }); }} />
            {state === 'offline' && <Checkbox label="Phone away from home" checked={away} onChange={() => { go({ away: !away }); }} />}
            <label>Front door <select value={current.door ?? ''} onChange={e => { go({ door: e.target.value as DoorState }); }}>
              <option disabled value="">Choose</option>{doorStates.map(value => <option key={value}>{value}</option>)}
            </select></label>
            <Button onClick={() => { go({ ring: (current.ring ?? 0) + 1 }); }}>The alarm rings</Button>
            <Button onClick={() => { go({ stall: (current.stall ?? 0) + 1 }); }}>Garage door gets stuck</Button>
            <Button onClick={() => { go({ fail: (current.fail ?? 0) + 1 }); }}>Fail the next change</Button>
            {reset}
          </div>
        </details>
      </div>}
      <div className="stage" data-place={real ? 'real' : place}>
        <iframe title={title} ref={frame} width={width} height={height} onLoad={() => { frame.current?.contentWindow?.postMessage(current, '*'); }} src="?screen=1" />
      </div>
    </div>
  </>;
}
