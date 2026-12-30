import { CircleHelp, DoorClosed, DoorOpen, LockKeyhole, LockKeyholeOpen, ShieldAlert, TriangleAlert } from 'lucide-react';
import { Button } from '@app/design';
import { AccessPanel } from './AccessCard';
import { label } from './client';
import { doorActions, doorStatus, type Entrance } from './doors';
import { useHouse } from './house';

const doorIcons = {
  positive: LockKeyhole, attention: LockKeyholeOpen, info: DoorOpen, closed: DoorClosed,
  danger: ShieldAlert, look: TriangleAlert, unknown: CircleHelp,
};

export function DoorCard({ entrance }: { entrance: Entrance }) {
  const { house, view, pad } = useHouse();
  const { lock, title, sensor } = entrance;
  const lockLabel = lock && label(lock);
  const detail = [lock?.room ?? sensor?.room, lockLabel !== title && lockLabel].filter(Boolean).join(' · ');
  const { text, tone, reason } = doorStatus(entrance);
  const order = lock && view.orders[lock.name];
  return (
    <AccessPanel title={title} room={detail} icon={doorIcons[tone]} tone={tone} reading={text}
      order={order} reason={reason}>
      {view.house === 'connected' && lock && doorActions(entrance, pad.available, view.unknownBolts.has(lock.name), order).map(action => (
        <Button key={action} variant={action === 'Unlock' ? 'secondary' : 'primary'} onClick={() => {
          if (action === 'Unlock') void house.askPad(pad, lock.name, 'unlock');
          else void house.order(lock.name, 'locked');
        }}>{action}</Button>
      ))}
    </AccessPanel>
  );
}
