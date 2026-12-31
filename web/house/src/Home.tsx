import { useEffect, useState, type ReactNode } from 'react';
import { ChevronRight, House } from 'lucide-react';
import { Button, Sheet } from '@app/design';

import { AccessCard } from './AccessCard';
import { accessLabels, accessStatus } from './access';
import { Cameras, CameraView } from './Cameras';
import { DoorCard } from './Door';
import { doorStatus } from './doors';
import { Layout } from './Layout';
import { RoomCard } from './Rooms';
import { inventory, type HouseItem } from './catalog';
import { label, needsPin, type Camera } from './client';
import { unreachable, useHouse } from './house';
import './home.css';

export function HomeLine({ open }: { open: () => void }) {
  const { view } = useHouse();
  const movement = view.cameras.find(c => c.moved_at && !needsPin(c));
  const ringing = view.devices.find(d => d.kind === 'alarm' && d.state === 'ringing');
  const garage = view.devices.find(d => d.kind === 'garage' && d.state !== 'closed');
  const alert = view.devices.find(d => d.kind !== 'door' && d.kind !== 'lock' && (d.alert || d.state === 'wet'));
  const statuses = inventory(view).flatMap(item => item.kind === 'door' ? [{ title: item.title, ...doorStatus(item.entrance) }] : []);
  const warning = statuses.find(s => s.tone !== 'positive' && s.tone !== 'closed');
  const first = statuses[0];
  const line = view.house === 'silent' ? unreachable(view.since)
    : ringing ? label(ringing) + ' · Ringing'
    : alert ? label(alert) + ' needs a look'
    : warning ? warning.title + ' · ' + warning.text + (warning.reason ? ' · ' + warning.reason : '')
    : garage ? label(garage) + ' · ' + accessLabels[accessStatus(garage, false).reading]
    : movement ? 'Movement at the ' + label(movement).toLowerCase()
    : first ? first.title + ' · ' + first.text : 'Home';
  return <Button fullWidth className={ringing ? 'house-line tone-danger' : 'house-line'} onClick={open}><House aria-hidden /><span>{line}</span><ChevronRight aria-hidden /></Button>;
}

// Resolve detail against the current authorized item every time. Removing a
// camera from a display also removes an open picture and its subscription.
type TileProps = {
  item: HouseItem; wall?: boolean; cameraAction?: (camera: Camera) => ReactNode;
};

export function HouseCard(props: TileProps) {
  const { view } = useHouse();
  // A reconnect must not reopen an old detail or resume a camera pass.
  return <Tile key={view.house} {...props} />;
}

function Tile({ item, wall = false, cameraAction }: TileProps) {
  const [detail, select] = useState<string>();
  useEffect(() => {
    if (!detail) return;
    const hide = () => { if (document.hidden) select(undefined); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); };
  }, [detail]);
  if (item.kind === 'door') return <DoorCard entrance={item.entrance} />;
  if ('device' in item) return <AccessCard device={item.device} />;
  if (item.kind === 'rules') return null;
  const room = item.kind === 'room';
  const cameras = room ? [] : item.kind === 'camera' ? [item.camera] : item.cameras;
  const camera = cameras.find(c => c.name === detail);
  return (
    <>
      {room
        ? <RoomCard room={item.title} devices={item.devices} fullLabels={wall} open={() => { select(item.key); }} />
        : <Cameras cameras={cameras} single={item.kind === 'camera'} open={c => { select(c.name); }} />}
      <Sheet open={room ? detail === item.key : !!camera} title={room ? 'Room' : 'Camera'}
        onClose={() => { select(undefined); }} className="house-sheet">
        {room ? <RoomCard room={item.title} devices={item.devices} />
          : camera && <><CameraView key={camera.name} camera={camera} />{cameraAction?.(camera)}</>}
      </Sheet>
    </>
  );
}

// An unconfigured, local-only wall (the joined build).
export function Home({ wall = false }: { wall?: boolean }) {
  const { view } = useHouse();
  const items = inventory(view).filter(item => item.kind !== 'camera');
  return (
    <div className="house-home">
      <Layout cards={items.map(item => ({
        id: item.key, size: 'half', content: <HouseCard item={item} wall={wall} />,
      }))} />
      {view.house === 'silent' && <p className="house-warning" role="status">{unreachable(view.since)}</p>}
    </div>
  );
}
