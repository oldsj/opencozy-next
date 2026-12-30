import { useState } from 'react';
import { Check, Clock, Plus } from 'lucide-react';
import { Button, Widget } from '@app/design';
import { HouseCard } from '../src/Home';
import { Layout } from '../src/Layout';
import { needsPin } from '../src/client';
import { useHouse, unreachable } from '../src/house';
import type { HouseItem } from '../src/catalog';
import { cardKey, type HouseId, type ViewCard } from '../src/views';
import { change, houseCard, localCards, toggleToday, useChoices } from './view-state';
import { houseIds, initialList } from './cottage';

function Rules({ parent }: { parent: boolean }) {
  const { paused } = useChoices();
  const { view } = useHouse();
  const [expanded, expand] = useState(false);
  const silent = view.house === 'silent';
  return (
    <Widget title="What ran today" icon={Clock}>
      <div className="house-stack">
        <p>{silent ? 'Not known' : '10:00 AM · Switched off the coffee pot'}</p>
        {expanded && <>
          <p className="house-meta">{silent ? 'Not known' : 'It had been on since 7:12 AM.'}</p>
          <p>{silent ? 'Not known' : 'Deck light on · 4:02 PM'}</p>
          <p className="house-meta">{silent ? 'Not known' : 'It was getting dark.'}</p>
          {parent && <Button disabled={silent} onClick={() => { change({ paused: !paused }); }}>{paused ? 'Resume' : 'Pause'} the coffee rule</Button>}
        </>}
        {paused && <p>{silent ? 'Not known' : 'Coffee rule paused'}</p>}
        <Button fullWidth disabled={silent} onClick={() => { expand(!expanded); }}>{expanded ? 'Show less' : 'See why'}</Button>
      </div>
    </Widget>
  );
}

function TodayButton({ id, title }: { id: HouseId; title: string }) {
  const { views, local, wall } = useChoices();
  const { view } = useHouse();
  const today = views.find(v => v.id === 'today');
  const shown = !!today?.cards.some(c => cardKey(c) === id);
  const last = shown && today?.cards.length === 1;
  const action = shown ? 'Remove from Today' : 'Show on Today';
  const visible = wall.scopes.includes('home') && localCards(view, local).has(id);
  return <>
    <Button variant="quiet" className="show-today" aria-label={action + ' · ' + title} aria-pressed={shown} disabled={last}
      onClick={() => { toggleToday(id); }}>
      {shown ? <Check size={18} /> : <Plus size={18} />}{action}
    </Button>
    {last && <p className="house-meta">Add another card to Today before removing the last one.</p>}
    {shown && (!visible || !wall.viewIds.includes('today')) &&
      <p className="house-meta">{visible ? 'Today is off on the wall.' : 'The wall can’t show this card.'} Check Displays in Settings.</p>}
  </>;
}

export function HomeTile({ item, wall = false, pin }: { item: HouseItem; wall?: boolean; pin?: HouseId | undefined }) {
  const tile = item.kind === 'rules' ? <Rules parent={!wall} /> : (
    <HouseCard item={item} wall={wall} cameraAction={camera => {
      const id = houseIds.get('camera-' + camera.name);
      return pin && id && <TodayButton id={id} title={camera.label} />;
    }} />
  );
  if (!pin) return tile;
  return (
    <div className="pin-card">
      {tile}
      <div className="pin-actions">
        <TodayButton id={pin} title={item.title} />
        {item.kind === 'cameras' && <details>
          <summary>Choose cameras</summary>
          {item.cameras.map(c => {
            const id = houseIds.get('camera-' + c.name);
            return id && <div key={id} className="pin-camera">
              <span>{c.label}{needsPin(c) && ' · PIN'}</span><TodayButton id={id} title={c.label} />
            </div>;
          })}
        </details>}
      </div>
    </div>
  );
}

// Home on the parent's phone is the local catalog. A display may have a
// different selection without removing the parent's way to find these cards.
export function PhoneCards({ today = false }: { today?: boolean }) {
  const { views } = useChoices();
  const { view } = useHouse();
  const items = localCards(view, initialList);
  const cards: ViewCard[] = today ? views.find(v => v.id === 'today')?.cards ?? []
    : [...items].flatMap(([id, item]) => item.kind === 'camera' ? [] : [houseCard(id)]);
  const slots = cards.flatMap(card => {
    if (card.kind !== 'house') return [];
    const id = card.houseCardId;
    const item = items.get(id);
    return item ? [{ id, size: card.size, content: <HomeTile item={item} pin={today ? undefined : id} /> }] : [];
  });
  if (today && !slots.length) return null;
  return <div className="house-home">
    {view.house === 'silent' && <p className="house-warning" role="status">{unreachable(view.since)}</p>}
    <Layout cards={slots} />
  </div>;
}
