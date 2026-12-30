import { ArrowDown, ArrowUp, GripVertical, Plus, RotateCcw } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { Button, Checkbox, CheckboxGroup, Input, SegmentedControl, Sheet, Widget } from '@app/design';
import { kids } from '../../demo/family';
import { cardLabels } from '../../src/routes/wall-view';
import { label, needsPin } from '../src/client';
import { entrances } from '../src/doors';
import { useHouse } from '../src/house';
import { cardKey, mayShow, tabsFor, type Screen, type View, type ViewCard } from '../src/views';
import { initialList } from './cottage';
import { change, familyCards, houseCard, localCards, saveView, useChoices } from './view-state';

function moved<T>(list: T[], from: number, to: number) {
  if (to < 0 || to >= list.length || from === to) return list;
  const next = list.slice();
  next.splice(to, 0, ...next.splice(from, 1));
  return next;
}

function Arrows({ title, index, count, move }: {
  title: string; index: number; count: number; move: (to: number) => void;
}) {
  return <>
    <Button variant="quiet" aria-label={'Move ' + title + ' up'} disabled={index === 0}
      onClick={() => { move(index - 1); }}><ArrowUp size={21} /></Button>
    <Button variant="quiet" aria-label={'Move ' + title + ' down'} disabled={index === count - 1}
      onClick={() => { move(index + 1); }}><ArrowDown size={21} /></Button>
  </>;
}

const idleTime = 120_000;

// No grant outlives this editor. A suspended page also checks the deadline
// on input so the first touch after waking cannot save an expired edit.
function useEditLimit(wall: boolean, close: () => void) {
  const last = useRef(0);
  useEffect(() => {
    if (!wall) return;
    let timer: ReturnType<typeof setTimeout>;
    function touch(event: Event) {
      if (Date.now() - last.current >= idleTime) {
        event.preventDefault();
        event.stopImmediatePropagation();
        close();
        return;
      }
      clearTimeout(timer);
      last.current = Date.now();
      timer = setTimeout(close, idleTime);
    }
    function hide() { if (document.hidden) close(); }
    if (!last.current) last.current = Date.now();
    timer = setTimeout(close, Math.max(0, idleTime - (Date.now() - last.current)));
    const events = ['pointerdown', 'keydown', 'click', 'wheel'];
    for (const name of events) document.addEventListener(name, touch, true);
    document.addEventListener('visibilitychange', hide);
    return () => {
      clearTimeout(timer);
      for (const name of events) document.removeEventListener(name, touch, true);
      document.removeEventListener('visibilitychange', hide);
    };
  }, [wall, close]);
}

export function ViewEditor({ view, display, close, atWall = false }: {
  view: View; display: Screen; close: () => void; atWall?: boolean;
}) {
  useEditLimit(atWall, close);
  const { view: house } = useHouse();
  const { local, views } = useChoices();
  const [name, rename] = useState(view.name);
  const [cards, setCards] = useState(view.cards);
  const [undo, remember] = useState<ViewCard[][]>([]);
  const [target, point] = useState('');
  const permitted = localCards(house, local);
  const known = atWall ? permitted : localCards(house, initialList);
  const available = new Set(permitted.keys());
  const canShow = (card: ViewCard) => mayShow(card, view, display, available);
  const days: ViewCard[] = kids.filter(k => !k.archived).map(child => ({ kind: 'today', childId: child.id, size: 'half' }));
  const choices = [...familyCards, ...days, ...Array.from(known.keys(), houseCard)];
  function titleOf(card: ViewCard) {
    if (atWall && !canShow(card)) return undefined;
    if (card.kind === 'house') {
      const item = known.get(card.houseCardId);
      if (!item) return undefined;
      return item.kind === 'camera' ? item.title + ' · Camera' + (needsPin(item.camera) ? ', PIN' : '') : item.title;
    }
    if (card.kind === 'personal') return undefined;
    if (card.kind === 'today') {
      if (!card.childId) return 'Children’s day';
      const child = kids.find(k => !k.archived && k.id === card.childId);
      return child && child.name + '’s day';
    }
    return cardLabels[card.kind].title;
  }
  function edit(next: ViewCard[]) {
    if (next === cards) return;
    remember([...undo, cards]);
    setCards(next);
  }
  const normalized = name.trim().toLowerCase();
  const duplicate = ['edit', 'rewards'].includes(normalized) ||
    views.some(v => !v.ownerId && v.id !== view.id && v.name.toLowerCase() === normalized);
  const canSave = !!name.trim() && !duplicate && cards.length > 0;
  const addable = choices.filter(c => (!atWall || canShow(c)) && !cards.some(row =>
    cardKey(row) === cardKey(c) || (row.kind === 'today' && c.kind === 'today' && (!c.childId || !row.childId))));
  return (
    <Sheet open onClose={close} className="view-editor" title={view.version ? 'Edit ' + view.name : 'Add a view'}
      description={atWall ? 'Closes after two minutes without a touch. Tap Done to save.' : 'Two half cards fit side by side on the wall.'}
      footer={<>
        <Button variant="quiet" disabled={!undo.length} onClick={() => {
          const previous = undo.at(-1);
          if (previous) { setCards(previous); remember(undo.slice(0, -1)); }
        }}><RotateCcw size={18} />Undo</Button>
        <Button variant="primary" disabled={!canSave} onClick={() => { saveView({ ...view, name, cards }); close(); }}>Done</Button>
      </>}>
      <div className="house-stack">
        {view.id !== 'home' && view.id !== 'today' && <Input label="Name" maxLength={80} value={name} required
          onChange={event => { rename(event.target.value); }} error={duplicate ? 'That name is in use.' : undefined} />}
        <ol className="arrange" aria-label="Cards, from top to bottom">
          {cards.map((card, i) => {
            const key = cardKey(card);
            const title = titleOf(card);
            const hidden = !canShow(card);
            const grouped = card.kind === 'today' && !card.childId;
            const move = (to: number) => { edit(moved(cards, i, to)); };
            const remove = <Button variant="quiet" aria-label={'Remove ' + (title ?? 'missing card')}
              onClick={() => { edit(cards.filter(c => c !== card)); }}>Remove</Button>;
            if (!title) return <li key={key}><div><strong>{atWall ? 'Card unavailable' : 'Card no longer available'}</strong>{remove}</div></li>;
            return <li key={key} data-row={key} className={target === key ? 'chosen' : ''}>
              <div>
                <span className="grip" aria-hidden onPointerDown={event => {
                  event.currentTarget.setPointerCapture(event.pointerId);
                }} onPointerMove={event => {
                  if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
                  point(document.elementFromPoint(event.clientX, event.clientY)?.closest<HTMLElement>('[data-row]')?.dataset.row ?? '');
                }} onPointerUp={() => { move(cards.findIndex(c => cardKey(c) === target)); point(''); }}
                onPointerCancel={() => { point(''); }}><GripVertical /></span>
                <strong>{title}</strong>{remove}
              </div>
              {hidden && <p className="house-meta">This display can’t show this card.</p>}
              <div>
                {grouped
                  ? <Button variant="quiet" onClick={() => { edit(cards.flatMap(c => c === card ? days : [c])); }}>Split by child</Button>
                  : <SegmentedControl label={'Width of ' + title} value={card.size}
                    options={[{ value: 'half', label: 'Half' }, { value: 'full', label: 'Full' }]}
                    onChange={size => { edit(cards.map(c => c === card ? { ...card, size } : c)); }} />}
                <Arrows index={i} count={cards.length} title={title} move={move} />
              </div>
            </li>;
          })}
        </ol>
        {!cards.length && <p>Choose a card to get started.</p>}
        {addable.length > 0 && <Widget title="Add a card">
          <div className="add-cards">{addable.map(card => {
            const title = titleOf(card);
            if (!title) return null;
            return <Button key={cardKey(card)} disabled={!canShow(card)} aria-label={'Add ' + title}
              onClick={() => { edit([...cards, card]); }}><Plus size={18} />{title}{!canShow(card) && ' · Off on wall'}</Button>;
          })}</div>
        </Widget>}
      </div>
    </Sheet>
  );
}

function DisplayAccess() {
  const { view } = useHouse();
  const { local } = useChoices();
  const devices = [
    ...view.devices.filter(d => d.kind !== 'lock' && d.kind !== 'door').map(d => ({ title: label(d), ids: [d.name], hint: d.room })),
    ...entrances(view.devices).map(({ sensor, lock, title }) => ({
      title, ids: [...sensor ? [sensor.name] : [], ...lock ? [lock.name] : []],
      hint: lock ? 'Parent PIN to unlock' : sensor?.room,
    })),
  ];
  return (
    <Widget title="Wall access">
      <CheckboxGroup legend="Allow on the family wall" description="Adding a card never changes these choices.">
        {devices.map(({ title, ids, hint }) => <Checkbox key={ids.join('/')} label={title} hint={hint}
          checked={ids.every(id => local.devices.includes(id))} onChange={event => {
            change({ local: { ...local, devices: event.currentTarget.checked ? [...local.devices, ...ids] : local.devices.filter(id => !ids.includes(id)) } });
          }} />)}
        {view.cameras.map(c => <Checkbox key={c.name} label={label(c)} hint={needsPin(c) ? 'Camera · Parent PIN' : 'Camera'}
          checked={local.cameras.includes(c.name)} onChange={event => {
            change({ local: { ...local, cameras: event.currentTarget.checked ? [...local.cameras, c.name] : local.cameras.filter(id => id !== c.name) } });
          }} />)}
        <Checkbox label="What ran today" checked={local.rules} onChange={e => { change({ local: { ...local, rules: e.target.checked } }); }} />
      </CheckboxGroup>
    </Widget>
  );
}

export function WallSettings() {
  const { views, wall, local } = useChoices();
  const { view: house } = useHouse();
  const [editing, edit] = useState<View>();
  const family = views.filter(v => !v.ownerId);
  const tabs = tabsFor(family, wall);
  const available = new Set(localCards(house, local).keys());
  const setTabs = (viewIds: string[]) => { change({ wall: { ...wall, viewIds } }); };
  return (
    <div className="house-grid">
      <div className="house-stack">
        <Widget title="Views">
          <div className="house-stack">
            {family.map(v => {
              const missing = v.cards.some(c => !mayShow(c, v, wall, available));
              return <div key={v.id} className="view-row">
                <span><strong>{v.name}</strong><small>{missing ? 'Some cards can’t show on this display.'
                  : v.cards.length === 1 ? '1 card' : String(v.cards.length) + ' cards'}</small></span>
                <Button aria-label={'Edit ' + v.name} onClick={() => { edit(v); }}>Edit</Button>
              </div>;
            })}
            <Button disabled={family.length >= 20} onClick={() => { edit({ id: crypto.randomUUID(), name: '', cards: [], version: 0 }); }}>
              <Plus size={20} />Add a view
            </Button>
          </div>
        </Widget>
        <Widget title="Displays">
          <p>Family wall</p><p className="house-meta">Choose the tabs and their order. The first one opens when the wall starts.</p>
          {[...tabs, ...family.filter(v => !wall.viewIds.includes(v.id))].map(v => {
            const i = wall.viewIds.indexOf(v.id);
            return <div className="view-row" key={v.id}>
              <Checkbox label={v.name} checked={i >= 0} disabled={i >= 0 && tabs.length === 1} onChange={e => {
                setTabs(e.target.checked ? [...wall.viewIds, v.id] : wall.viewIds.filter(id => id !== v.id));
              }} />
              {i >= 0 && <Arrows index={i} count={tabs.length} title={v.name} move={to => { setTabs(moved(wall.viewIds, i, to)); }} />}
            </div>;
          })}
        </Widget>
        <Widget title="Later"><p>History, scenes, heating and music.</p></Widget>
      </div>
      <DisplayAccess />
      {editing && <ViewEditor view={editing} display={wall} close={() => { edit(undefined); }} />}
    </div>
  );
}
