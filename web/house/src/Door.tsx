import { CircleHelp, DoorClosed, DoorOpen, LockKeyhole, LockKeyholeOpen, ShieldAlert, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Button, Widget } from '@app/design';
import { label } from './client';
import { doorStatus, type Entrance } from './doors';
import { useHouse } from './house';

export const doorIcons = {
  positive: LockKeyhole, attention: LockKeyholeOpen, info: DoorOpen, closed: DoorClosed,
  danger: ShieldAlert, look: TriangleAlert, unknown: CircleHelp,
};

export function DoorCard({ entrance }: { entrance: Entrance }) {
  const { house, view, pad } = useHouse();
  const [reply, setReply] = useState('');
  const { lock, title, sensor } = entrance;
  const lockLabel = lock && label(lock);
  const detail = [lock?.room ?? sensor?.room, lockLabel !== title && lockLabel].filter(Boolean).join(' · ');
  const { text, tone, action, reason } = doorStatus(entrance, pad.available);
  const order = lock && view.orders[lock.name];
  const busy = order?.pending || reply === 'On its way…';
  const problem = order?.problem ?? reply;
  async function act(name: string) {
    setReply('');
    if (action === 'Lock') return house.order(name, 'locked');
    if (action !== 'Unlock') return;
    setReply('On its way…');
    try {
      const result = await pad.unlock(name);
      setReply({
        done: '', cancelled: '', door_failed: 'Check the door.', paused: 'Try again later.',
        house_silent: 'No word from the house.',
      }[result]);
    } catch {
      setReply('Check the door.');
    }
  }
  return (
    <Widget className={'house-door tone-' + tone} title={title} icon={doorIcons[tone]}
      action={action && lock && <Button variant={action === 'Unlock' ? 'secondary' : 'primary'} disabled={busy}
        onClick={() => void act(lock.name)}>{action}</Button>}>
      {detail && <p className="house-meta">{detail}</p>}
      <div className="house-status" role="status">
        {text}
        {busy ? <span className="house-meta"> · On its way…</span>
          : problem && problem !== reason && <span className="text-danger-ink"> · {problem}</span>}
        {reason && <p className="house-meta">{reason}</p>}
      </div>
      {lock && !pad.available && <p className="house-meta">Unlock in the app or at the door.</p>}
    </Widget>
  );
}
