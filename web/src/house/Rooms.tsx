import { ChevronRight, Droplets, Fan, Lamp, Plug, Thermometer, type LucideIcon } from 'lucide-react';
import { Button, Widget, cx } from '@app/design';
import type { HouseItem } from './catalog';
import { label, placed, type Device, type Setting } from './client';
import { useHouse } from './house';

export const icons: Record<string, LucideIcon> = { light: Lamp, fan: Fan, plug: Plug, switch: Plug };
// Anything but a clear yes or no is not known, never "Off".
const settingOf = ({ state }: Device) => state !== null && typeof state === 'object' && 'on' in state && typeof state.on === 'boolean' ? state : undefined;

function read(device: Device) {
  const setting = settingOf(device);
  if (device.alert) return 'Needs a look';
  if (!setting) return 'Not known';
  if (!setting.on) return 'Off';
  if (setting.speed !== undefined) return String(setting.speed) + '%';
  if (setting.brightness !== undefined) return String(setting.brightness) + '%';
  return 'On';
}

function Switch({ device, detail = false, compact = false, title = label(device) }: {
  device: Device; detail?: boolean; compact?: boolean; title?: string;
}) {
  const { house, view } = useHouse();
  const { name, kind } = device;
  const setting = settingOf(device);
  const order = view.orders[name];
  const Icon = icons[kind] ?? Plug;
  const nameOnCard = compact && kind === 'fan' ? 'Fan' : compact && kind === 'light' ? 'Light' : title;
  const caption = order?.pending ? 'On its way…' : order?.problem ?? read(device);
  const send = (value: Setting) => { void house.order(name, value); };
  const level = kind === 'fan' ? 'speed' : 'brightness';
  return (
    <div className="house-control">
      <button type="button" className={cx('house-switch', setting?.on && 'is-on', order?.problem && 'has-error')}
        disabled={!setting || order?.pending} aria-pressed={setting?.on}
        aria-label={title + ' · ' + caption} onClick={() => { if (setting) send({ on: !setting.on }); }}>
        {!order?.problem && <Icon size={21} aria-hidden />}
        <span>{nameOnCard}
          <strong aria-live="polite">{caption}</strong></span>
      </button>
      {detail && setting && setting[level] !== undefined && (
        <div className="house-stack">
          <p>{kind === 'fan' ? 'Fan speed' : 'Brightness'}</p>
          <div className="house-levels">
            {[20, 40, 60, 80, 100].map(value => (
              <Button key={value} disabled={order?.pending} aria-pressed={setting.on && setting[level] === value}
                variant={setting.on && setting[level] === value ? 'primary' : 'secondary'}
                onClick={() => { send({ on: true, [level]: value }); }}>{value}%</Button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function Leak({ device }: { device: Device }) {
  const wet = device.alert || device.state === 'wet';
  return (
    <div className={cx('house-switch', wet && 'has-error')} role="status">
      <Droplets size={21} aria-hidden />
      <span>{label(device)}<strong>{wet ? 'Water found' : device.state === 'dry' ? 'Dry' : 'Not known'}</strong></span>
    </div>
  );
}

// One switch for all of them, and each with its own answer below. On when one
// is on. One that isn't known is said, and never counts as off.
export function GroupCard({ item: { id, title, devices } }: { item: Extract<HouseItem, { kind: 'group' }> }) {
  const { house, view } = useHouse();
  const known = devices.flatMap(d => settingOf(d) ?? []);
  const missing = devices.length - known.length;
  const on = known.some(setting => setting.on);
  const busy = view.switching.has(id) || devices.some(d => view.orders[d.name]?.pending);
  const reading = on ? 'On' : missing ? '' : 'Off';
  const unknown = !missing ? '' : known.length ? String(missing) + ' not known' : 'Not known';
  const caption = busy ? 'On its way…' : [reading, unknown].filter(Boolean).join(' · ');
  const Icon = devices.every(d => d.kind === 'fan') ? Fan : Lamp;
  return (
    <Widget title={title} icon={Icon} className="house-room">
      <div className="house-stack">
        <button type="button" className={cx('house-switch', on && 'is-on')} disabled={!known.length || busy}
          aria-pressed={on || (missing ? 'mixed' : false)} aria-label={title + ' · ' + caption}
          onClick={() => { void house.orderGroup(id, !on); }}>
          <Icon size={21} aria-hidden />
          <span>All<strong aria-live="polite">{caption}</strong></span>
        </button>
        <div className="house-controls">
          {devices.map(d => <Switch key={d.name} device={d} title={placed(d)} />)}
        </div>
      </div>
    </Widget>
  );
}

export function RoomCard({ room, devices, open, fullLabels = false, icon }: {
  room: string; devices: Device[]; open?: () => void; fullLabels?: boolean; icon?: LucideIcon | undefined;
}) {
  const { view } = useHouse();
  const temperature = devices.find(d => d.kind === 'temperature')?.state;
  const degrees = temperature !== null && typeof temperature === 'object' && 'fahrenheit' in temperature && Number.isFinite(temperature.fahrenheit) ? String(temperature.fahrenheit) + '°F'
    : temperature ? 'Not known' : '';
  return (
    <Widget title={room} icon={icon ?? (devices.some(d => d.kind === 'leak') ? Droplets : temperature ? Thermometer : Lamp)} className="house-room"
      action={open ? (
        <button className="house-more" type="button" aria-label={'Open ' + room} disabled={view.house === 'silent'} onClick={open}>
          {degrees || 'More'}<ChevronRight size={19} aria-hidden />
        </button>
      ) : degrees}>
      <div className={open ? 'house-controls' : 'house-stack'}>
        {devices.map(d => icons[d.kind]
          ? <Switch device={d} key={d.name} detail={!open} compact={!!open && !fullLabels} />
          : d.kind === 'leak' ? <Leak device={d} key={d.name} /> : null)}
      </div>
    </Widget>
  );
}
