import { Layout, type Slot } from '../routes/Layout';
import { cardKey, type ViewCard } from '../routes/view-cards';
import { Picture } from './Cameras';
import { PlanCards } from './Plans';
import { needsPin, type Camera } from './client';
import { time, useHouse } from './house';
import './office.css';

// The house must identify this as an individual display. A card kind,
// a page name or a URL is never proof of who is looking.
export function Office({ owner, cards, slots }: { owner: string; cards: ViewCard[]; slots: Slot[] }) {
  const { training, catalog, view } = useHouse();
  if (!owner || owner !== view.plans_owner) return null;
  const cameras = new Map<string, Camera>();
  const doors: Slot[] = [];
  const other: Slot[] = [];
  const side: ('tasks' | 'hours')[] = [];
  let showTraining = false;
  for (const card of cards) {
    const { kind, houseCardId } = card;
    if (kind === 'tasks' || kind === 'hours') {
      side.push(kind);
      continue;
    }
    if (kind === 'training') {
      showTraining = true;
      continue;
    }
    const slot = slots.find(s => s.id === cardKey(card));
    if (!slot) continue;
    const item = houseCardId ? catalog.get(houseCardId) : undefined;
    if (item?.kind === 'camera') cameras.set(item.camera.name, item.camera);
    else if (item?.kind === 'cameras') for (const camera of item.cameras) cameras.set(camera.name, camera);
    else if (item?.kind === 'door' || item?.kind === 'garage' || item?.kind === 'alarm') doors.push(slot);
    else other.push(slot);
  }
  const main: Slot[] = [];
  if (cameras.size) main.push({
    id: 'cameras', size: 'full',
    content: <div className="office-cams">
      {[...cameras.values()].map(camera => (
        <figure key={camera.name}>
          {view.house === 'silent' || needsPin(camera) ? (
            <><p>{view.house === 'silent' ? 'No picture' : 'Parent PIN needed'}</p><figcaption>{camera.label}</figcaption></>
          ) : (
            <Picture camera={camera} live>{(picture, current) => <>
              {picture}
              <figcaption>{camera.label}<small>{camera.moved_at ? 'Movement · ' + time(camera.moved_at) : current && 'Live'}</small></figcaption>
            </>}</Picture>
          )}
        </figure>
      ))}
    </div>,
  });
  if (doors.length) main.push({
    id: 'doors', size: 'full',
    content: <div className="office-doors">{doors.map(slot => <div key={slot.id}>{slot.content}</div>)}</div>,
  });
  if (showTraining && training) main.push({ id: 'training', size: 'full', content: training });
  main.push(...other);
  return (
    <div className="office">
      {main.length > 0 && <Layout cards={main} fill />}
      {side.length > 0 && <aside><PlanCards key={view.plansRevision} owner={owner} kinds={side} /></aside>}
    </div>
  );
}
