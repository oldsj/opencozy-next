import { useEffect, useState } from 'react';
import { ChevronRight, House } from 'lucide-react';
import { Button, Sheet } from '@app/design';

import { AccessCard } from './AccessCard';
import { accessLabels, accessStatus } from './access';
import { Cameras, CameraView } from './Cameras';
import { DoorCard } from './Door';
import { doorStatus } from './doors';
import { Layout } from '../routes/Layout';
import { GroupCard, RoomCard, icons } from './Rooms';
import type { HouseItem } from './catalog';
import { label, needsPin } from './client';
import { unreachable, useHouse } from './house';
import './home.css';

export function HomeLine({ open }: { open: () => void }) {
  const { view, items } = useHouse();
  const movement = view.cameras.find(c => c.moved_at && !needsPin(c));
  const ringing = view.devices.find(d => d.kind === 'alarm' && d.state === 'ringing');
  const garage = view.devices.find(d => d.kind === 'garage' && d.state !== 'closed');
  const alert = view.devices.find(d => d.kind !== 'door' && d.kind !== 'lock' && (d.alert || d.state === 'wet'));
  const statuses = items.flatMap(item => item.kind === 'door' ? [{ title: item.title, ...doorStatus(item.entrance) }] : []);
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
  item: HouseItem; wall?: boolean;
};

export function HouseCard(props: TileProps) {
  const { view } = useHouse();
  // A reconnect must not reopen an old detail or resume a camera pass.
  return <Tile key={view.round} {...props} />;
}

function Tile({ item, wall = false }: TileProps) {
  const [detail, select] = useState<string>();
  useEffect(() => {
    if (!detail) return;
    const hide = () => { if (document.hidden) select(undefined); };
    document.addEventListener('visibilitychange', hide);
    return () => { document.removeEventListener('visibilitychange', hide); };
  }, [detail]);
  if (item.kind === 'door') return <DoorCard entrance={item.entrance} />;
  if ('device' in item) {
    const { kind, device, title } = item;
    return kind === 'device' ? <RoomCard room={title} devices={[device]} icon={icons[device.kind]} /> : <AccessCard device={device} />;
  }
  if (item.kind === 'group') return <GroupCard item={item} />;
  const room = item.kind === 'room';
  const cameras = room ? [] : item.kind === 'camera' ? [item.camera] : item.cameras;
  const camera = cameras.find(c => c.name === detail);
  return (
    <>
      {room
        ? <RoomCard room={item.title} devices={item.devices} fullLabels={wall} open={() => { select(item.key); }} />
        : <Cameras cameras={cameras} single={item.kind === 'camera'} open={c => { select(c.name); }} />}
      <Sheet open={room ? detail === item.key : !!camera} title={room ? 'Room' : 'Camera'}
        onClose={() => { select(undefined); }} className={room ? 'house-sheet' : 'house-sheet house-camera-sheet'}>
        {room ? <RoomCard room={item.title} devices={item.devices} />
          : camera && <CameraView key={camera.name} camera={camera} />}
      </Sheet>
    </>
  );
}

// The whole house has one group of cameras. Individual cameras, single
// devices and groups of lamps can stand alone on a page a parent chose.
export function Home({ wall = false }: { wall?: boolean }) {
  const { items, warning } = useHouse();
  return (
    <div className="house-home">
      {warning && <p className="house-warning" role="status">{warning}</p>}
      <Layout cards={items.map(item => ({
        id: item.key, size: 'half', content: <HouseCard item={item} wall={wall} />,
      }))} />
    </div>
  );
}
