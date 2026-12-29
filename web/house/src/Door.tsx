import { CircleHelp, DoorOpen, LockKeyhole, LockKeyholeOpen, ShieldAlert, TriangleAlert } from 'lucide-react';
import { useState } from 'react';
import { Button, Widget } from '@app/design';
import { label, type Device } from './client';
import { useHouse } from './house';

const signs = {
  locked: { icon: LockKeyhole, text: 'Locked and closed', tone: 'positive' },
  unlocked: { icon: LockKeyholeOpen, text: 'Unlocked', tone: 'attention' },
  open: { icon: DoorOpen, text: 'Open', tone: 'info' },
  jammed: { icon: ShieldAlert, text: 'Jammed', tone: 'danger' },
  look: { icon: TriangleAlert, text: 'Needs a look', tone: 'look' },
  unknown: { icon: CircleHelp, text: 'Not known', tone: 'unknown' },
};

// Never infer "closed" from a bolt, or "locked" from the door contact.
export function doorStatus(door?: Device, lock?: Device) {
  if (lock?.state === 'jammed' || lock?.bolt === 'jammed') return signs.jammed;
  if (door?.state === 'open') return signs.open;
  if (lock?.needs_a_look || door?.needs_a_look || lock?.alert || door?.alert) return signs.look;
  if (door?.state !== 'closed') return signs.unknown;
  if (lock?.state === 'unlocked') return signs.unlocked;
  if (lock?.state === 'locked') return signs.locked;
  return signs.unknown;
}

export function DoorCard({ door, lock }: { door: Device | undefined; lock: Device | undefined }) {
  const { house, view, pad } = useHouse();
  const [reply, setReply] = useState('');
  const sign = doorStatus(door, lock);
  const order = lock && view.orders[lock.name];
  const busy = order?.pending || reply === 'On its way…';
  const problem = order?.problem ?? reply;
  const canUnlock = pad.available && sign === signs.locked;
  const action = sign === signs.unlocked ? 'Lock' : canUnlock ? 'Unlock' : null;
  async function act(name: string) {
    setReply('');
    if (!canUnlock) return house.order(name, 'locked');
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
    <Widget className={'house-door tone-' + sign.tone} title={label(door ?? lock ?? { name: 'front-door' })} icon={sign.icon}
      action={action && lock && <Button variant={canUnlock ? 'secondary' : 'primary'} disabled={busy}
        onClick={() => void act(lock.name)}>{action}</Button>}>
      <div className="house-status" role="status">
        {sign.text}
        {busy ? <span className="house-meta"> · On its way…</span>
          : problem && <span className="text-danger-ink"> · {problem}</span>}
      </div>
      {!pad.available && <p className="house-meta">Unlock in the app or at the door.</p>}
    </Widget>
  );
}
