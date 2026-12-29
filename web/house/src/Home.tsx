import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, House } from 'lucide-react';
import { Button, Sheet } from '@app/design';

import { Cameras, CameraView } from './Cameras';
import { DoorCard } from './Door';
import { doorStatus, entrances } from './doors';
import { Layout, type Arrangement, type Card } from './Layout';
import { RoomCard } from './Rooms';
import { label, needsPin } from './client';
import { unreachable, useHouse } from './house';
import './home.css';

export type WallList = string[] | null;
const roomOf = (room?: string) => room || 'Other';

function useCards(allowed: WallList) {
  const { view } = useHouse();
  const visible = ({ name }: { name: string }) => !allowed || allowed.includes(name);
  const cameras = view.cameras.filter(visible);
  const doors = entrances(view.devices).filter(({ sensor, lock }) =>
    (!sensor || visible(sensor)) && (!lock || visible(lock)));
  const other = view.devices.filter(d => d.kind !== 'lock' && d.kind !== 'door' && visible(d));
  const rooms = [...new Set([...view.rooms, ...other.map(d => roomOf(d.room))])];
  return { view, doors, cameras, rooms, other };
}

export function HomeLine({ open, allowed = null }: { open: () => void; allowed?: WallList }) {
  const { view, doors, cameras, other } = useCards(allowed);
  const movement = cameras.find(c => c.moved_at && !needsPin(c));
  const alert = other.find(d => d.alert || d.state === 'wet');
  const statuses = doors.map(entry => ({ title: entry.title, ...doorStatus(entry) }));
  const warning = statuses.find(s => s.tone !== 'positive' && s.tone !== 'closed');
  const first = statuses[0];
  const line = view.house === 'silent' ? unreachable(view.since)
    : alert ? label(alert) + ' needs a look'
    : warning ? warning.title + ' · ' + warning.text + (warning.reason ? ' · ' + warning.reason : '')
    : movement ? 'Movement at the ' + label(movement).toLowerCase()
    : first ? first.title + ' · ' + first.text : 'Home';
  return <Button fullWidth className="house-line" onClick={open}><House aria-hidden /><span>{line}</span><ChevronRight aria-hidden /></Button>;
}

type Detail = { kind: 'room' | 'camera'; name: string };
export function Home({ wall = false, allowed = null, arrangement, extra = [], padView }: {
  wall?: boolean; allowed?: WallList; arrangement?: Arrangement[] | undefined;
  extra?: Card[]; padView?: ReactNode;
}) {
  const { view, doors, cameras, rooms, other } = useCards(allowed);
  const [detail, open] = useState<Detail | null>(null);
  const close = () => { open(null); };
  const connected = view.house === 'connected';
  useEffect(() => {
    const hide = () => { if (document.hidden && detail?.kind === 'camera') close(); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); };
  }, [detail]);

  const inRoom = (room: string) => other.filter(d => roomOf(d.room) === room);
  const camera = detail?.kind === 'camera' ? cameras.find(c => c.name === detail.name) : undefined;
  const cards: Card[] = doors.map(entrance => ({
    id: entrance.id, content: <DoorCard key={view.house} entrance={entrance} />,
  }));
  if (cameras.length) cards.push({ id: 'cameras', content: <Cameras cameras={cameras} open={c => { open({ kind: 'camera', name: c.name }); }} /> });
  for (const room of rooms) {
    const devices = inRoom(room);
    if (devices.length) cards.push({
      id: 'room-' + room,
      content: <RoomCard room={room} devices={devices} fullLabels={wall} open={() => { open({ kind: 'room', name: room }); }} />,
    });
  }

  const body = detail?.kind === 'room'
    ? <RoomCard room={detail.name} devices={inRoom(detail.name)} />
    : camera && <CameraView key={camera.name} camera={camera} />;
  return (
    <div className="house-home">
      {!connected && <p className="house-warning" role="status">{unreachable(view.since)}</p>}
      <div hidden={wall && connected && !!(body || padView)}>
        <Layout cards={[...cards, ...extra]} arrangement={arrangement} />
      </div>
      {wall && connected && body && (
        <div hidden={!!padView}>
          <div className="house-inside"><Button onClick={close}><ArrowLeft aria-hidden />Back to Home</Button>{body}</div>
        </div>
      )}
      {wall && connected && padView}
      {!wall && connected && <Sheet open={!!body} title={camera ? 'Camera' : 'Room'} onClose={close} className="house-sheet">{body}</Sheet>}
    </div>
  );
}
