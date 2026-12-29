import { useEffect, useState, type ReactNode } from 'react';
import { ArrowLeft, ChevronRight, House } from 'lucide-react';
import { Button, Sheet } from '@app/design';

import { Cameras, CameraView } from './Cameras';
import { DoorCard, doorStatus } from './Door';
import { Layout, type Arrangement, type Card } from './Layout';
import { RoomCard } from './Rooms';
import { label } from './client';
import { unreachable, useHouse } from './house';
import './home.css';

export type WallList = string[] | null;
const roomOf = (room?: string) => room || 'Other';

function useCards(allowed: WallList) {
  const { view } = useHouse();
  const visible = ({ name }: { name: string }) => !allowed || allowed.includes(name);
  const devices = view.devices.filter(visible);
  const cameras = view.cameras.filter(visible);
  const door = devices.find(d => d.kind === 'door');
  const lock = devices.find(d => d.kind === 'lock');
  const other = devices.filter(d => d !== door && d !== lock);
  const rooms = [...new Set([...view.rooms, ...other.map(d => roomOf(d.room))])];
  return { view, door, lock, cameras, rooms, other };
}

export function HomeLine({ open, allowed = null }: { open: () => void; allowed?: WallList }) {
  const { view, door, lock, cameras, other } = useCards(allowed);
  const movement = cameras.find(c => c.moved_at && !c.needs_pin);
  const alert = other.find(d => d.alert);
  const status = doorStatus(door, lock);
  const line = view.house === 'silent' ? unreachable(view.since)
    : alert ? label(alert) + ' needs a look'
    : (lock || door) && status.tone !== 'positive' ? 'Front door · ' + status.text
    : movement ? 'Movement at the ' + label(movement).toLowerCase()
    : lock && door ? 'Front door · ' + status.text : 'Home';
  return <Button fullWidth className="house-line" onClick={open}><House aria-hidden /><span>{line}</span><ChevronRight aria-hidden /></Button>;
}

type Detail = { kind: 'room' | 'camera'; name: string };
export function Home({ wall = false, allowed = null, arrangement, extra = [], padView }: {
  wall?: boolean; allowed?: WallList; arrangement?: Arrangement[] | undefined;
  extra?: Card[]; padView?: ReactNode;
}) {
  const { view, door, lock, cameras, rooms, other } = useCards(allowed);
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
  const cards: Card[] = [];
  if (door || lock) cards.push({ id: 'door', content: <DoorCard key={view.house} door={door} lock={lock} /> });
  if (cameras.length) cards.push({ id: 'cameras', content: <Cameras cameras={cameras} open={c => { open({ kind: 'camera', name: c.name }); }} /> });
  for (const room of rooms) {
    const devices = inRoom(room);
    if (devices.length) cards.push({
      id: 'room-' + room,
      content: <RoomCard room={room} devices={devices} open={() => { open({ kind: 'room', name: room }); }} />,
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
