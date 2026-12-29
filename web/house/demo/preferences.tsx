import { useState, useSyncExternalStore } from 'react';
import { ArrowDown, ArrowUp, Clock, GripVertical, RotateCcw } from 'lucide-react';
import { Button, Checkbox, CheckboxGroup, Widget } from '@app/design';
import { label } from '../src/client';
import { type Arrangement } from '../src/Layout';
import { useHouse } from '../src/house';
import type { WallList } from '../src/Home';

const names = new Map([
  ['door', 'Front door'], ['cameras', 'Cameras'], ['room-Deck', 'Deck'], ['room-Den', 'Den'],
  ['room-Kitchen', 'Kitchen'], ['rules', 'What ran today'], ['calendar', 'Calendar'], ['meals', 'Meals'],
]);
type Preferences = { allowed: WallList; arranged: Arrangement[] | undefined; paused: boolean };
let choices: Preferences = { allowed: null, arranged: undefined, paused: false };
const listeners = new Set<() => void>();
function change(next: Partial<Preferences>) {
  choices = { ...choices, ...next };
  for (const fn of listeners) fn();
}
function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => { listeners.delete(fn); };
}
export const useChoices = () => useSyncExternalStore(subscribe, () => choices);

function Arrange() {
  const { arranged } = useChoices();
  const rows = arranged ?? Array.from(names.keys(), id => ({ id, large: false, hidden: false }));
  const [previous, remember] = useState<Arrangement[][]>([]);
  const [drag, grab] = useState('');
  const [target, point] = useState('');
  function edit(next: Arrangement[]) {
    remember([...previous, rows]);
    change({ arranged: next });
  }
  function move(from: number, to: number) {
    const row = rows[from];
    if (!row || to < 0 || to >= rows.length || from === to) return;
    const next = rows.filter(item => item !== row);
    next.splice(to, 0, row);
    edit(next);
  }
  return (
    <Widget title="Arrange the wall" action={<Button variant="quiet" disabled={!previous.length} onClick={() => {
      change({ arranged: previous.length === 1 ? undefined : previous.at(-1) });
      remember(previous.slice(0, -1));
    }}><RotateCcw size={18} />Undo</Button>}>
      <p className="house-meta">Chores and TVs stay above the cards. The first edit puts this list on Home.</p>
      <ol className="arrange">
        {rows.map((row, i) => {
          const title = names.get(row.id) ?? row.id;
          const update = (partial: Partial<Arrangement>) => { edit(rows.map(r => r === row ? { ...row, ...partial } : r)); };
          return (
            <li key={row.id} data-row={row.id} className={target === row.id ? 'chosen' : ''}>
              <div>
                <span className="grip" aria-hidden onPointerDown={event => {
                  event.currentTarget.setPointerCapture(event.pointerId);
                  grab(row.id);
                }} onPointerMove={event => {
                  if (drag !== row.id) return;
                  point(document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-row]')?.dataset.row ?? '');
                }} onPointerUp={() => {
                  move(i, rows.findIndex(r => r.id === target));
                  grab(''); point('');
                }} onPointerCancel={() => { grab(''); point(''); }}><GripVertical /></span>
                <strong>{title}</strong>
                <Button aria-label={'Move ' + title + ' up'} disabled={!i} onClick={() => { move(i, i - 1); }}><ArrowUp size={18} /></Button>
                <Button aria-label={'Move ' + title + ' down'} disabled={i === rows.length - 1} onClick={() => { move(i, i + 1); }}><ArrowDown size={18} /></Button>
              </div>
              <div>
                {!row.hidden && <Button variant="quiet" onClick={() => { update({ large: !row.large }); }}>{row.large ? 'Smaller' : 'Larger'}</Button>}
                <Button variant="quiet" onClick={() => { update({ hidden: !row.hidden }); }}>{row.hidden ? 'Add' : 'Remove'}</Button>
              </div>
            </li>
          );
        })}
      </ol>
    </Widget>
  );
}

export function WallSettings() {
  const { view } = useHouse();
  const { allowed } = useChoices();
  const list = allowed ?? [];
  const items = [...view.devices.filter(d => d.kind !== 'lock'), ...view.cameras];
  return (
    <div className="house-grid">
      <div className="house-stack">
        <Widget title="Family wall">
          <CheckboxGroup legend="Show on the wall" description="The wall starts with an example. Your first choice replaces it.">
            {items.map(item => {
              const ids = 'kind' in item && item.kind === 'door' ? [item.name, ...view.devices.filter(d => d.kind === 'lock').map(d => d.name)] : [item.name];
              const hint = 'needs_pin' in item ? item.needs_pin ? 'Camera · Parent PIN' : 'Camera' : item.kind === 'door' ? 'Lock · Parent PIN to unlock' : item.room;
              return <Checkbox key={item.name} label={label(item)} hint={hint} checked={list.includes(item.name)} onChange={event => {
                change({ allowed: event.currentTarget.checked ? [...list, ...ids] : list.filter(id => !ids.includes(id)) });
              }} />;
            })}
          </CheckboxGroup>
        </Widget>
        <Widget title="Later"><p>History, scenes, heating and music.</p></Widget>
      </div>
      <Arrange />
    </div>
  );
}

export function Rules({ parent = false }: { parent?: boolean }) {
  const { paused } = useChoices();
  const { view } = useHouse();
  const [expanded, expand] = useState(false);
  if (view.house === 'silent') return null;
  return (
    <Widget title="What ran today" icon={Clock}>
      <div className="house-stack">
        <p>10:00 AM · Switched off the coffee pot</p>
        {expanded && <>
          <p className="house-meta">It had been on since 7:12 AM.</p>
          <p>Deck light on · 4:02 PM</p><p className="house-meta">It was getting dark.</p>
          {parent && <Button onClick={() => { change({ paused: !paused }); }}>{paused ? 'Resume' : 'Pause'} the coffee rule</Button>}
        </>}
        {paused && <p>Coffee rule paused</p>}
        <Button fullWidth onClick={() => { expand(!expanded); }}>{expanded ? 'Show less' : 'See why'}</Button>
      </div>
    </Widget>
  );
}
