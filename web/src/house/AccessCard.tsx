import { CircleHelp, Shield, ShieldCheck, Siren, Warehouse, type LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button, Widget } from '@app/design';
import { accessLabels, accessStatus, canAsk, type Order } from './access';
import { label, type Device } from './client';
import { useHouse } from './house';

const signs = {
  closed: [Warehouse, 'closed'], moving: [Warehouse, 'attention'], open: [Warehouse, 'info'],
  off: [Shield, 'closed'], on: [ShieldCheck, 'positive'], ringing: [Siren, 'danger'],
  unknown: [CircleHelp, 'unknown'],
} as const;
const buttons = { openGarage: 'Open', alarmOn: 'Turn on', alarmOff: 'Turn off' };
const progress = { openGarage: 'Opening…', alarmOn: 'Turning on…', alarmOff: 'Turning off…', unlock: 'Unlocking…' };

interface PanelProps {
  title: string;
  room: string | undefined;
  icon: LucideIcon;
  tone: string;
  reading: string;
  order: Order | undefined;
  reason?: string | undefined;
  ringing?: boolean;
  children: ReactNode;
}

export function AccessPanel({ title, room, icon, tone, reading, order, reason, ringing, children }: PanelProps) {
  return (
    <Widget className={'house-access tone-' + tone} title={title} icon={icon}
      action={room && <span className="house-meta">{room}</span>}>
      <div className="access-reading house-status" role={ringing ? 'alert' : 'status'}>
        {reading}
        {reason && <p className="house-meta">{reason}</p>}
        {order?.problem && order.problem !== reason && <p className="house-meta text-danger-ink">{order.problem}</p>}
      </div>
      <div className="access-actions">
        {order?.pending && !order.entering && (
          <span className="house-meta" role="status">{order.action ? progress[order.action] : 'Locking…'}</span>
        )}
        {children}
      </div>
    </Widget>
  );
}

export function AccessCard({ device }: { device: Device }) {
  const { house, view, pad } = useHouse();
  const { name, room } = device;
  const stuck = view.stuck.has(name);
  const { reading, actions } = accessStatus(device, pad.available && view.house === 'connected', stuck);
  const [icon, tone] = signs[reading];
  const order = view.orders[name];
  return (
    <AccessPanel title={label(device)} room={room} icon={icon} tone={tone} reading={accessLabels[reading]}
      ringing={reading === 'ringing'} order={order} reason={stuck ? 'Check the door.' : undefined}>
      {reading === 'open' && <span className="house-meta">Close it at the door.</span>}
      {actions.filter(action => canAsk(device, action, order, stuck)).map(action => (
        <Button key={action} variant={action === 'alarmOn' ? 'primary' : 'secondary'}
          onClick={() => { void house.askPad(pad, name, action); }}>{buttons[action]}</Button>
      ))}
    </AccessPanel>
  );
}
