import { ChevronRight, Droplets, Fan, Lamp, Plug, Thermometer, type LucideIcon } from 'lucide-react';
import { Button, Widget, cx } from '@app/design';
import { label, type Device, type Setting } from './client';
import { useHouse } from './house';

const icons: Record<string, LucideIcon> = { light: Lamp, fan: Fan, plug: Plug, switch: Plug };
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

function Switch({ device, detail, compact }: { device: Device; detail: boolean; compact: boolean }) {
  const { house, view } = useHouse();
  const { name, kind } = device;
  const setting = settingOf(device);
  const order = view.orders[name];
  const Icon = icons[kind] ?? Plug;
  const title = label(device);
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

export function RoomCard({ room, devices, open, fullLabels = false }: {
  room: string; devices: Device[]; open?: () => void; fullLabels?: boolean;
}) {
  const { view } = useHouse();
  const temperature = devices.find(d => d.kind === 'temperature')?.state;
  const degrees = temperature !== null && typeof temperature === 'object' && 'fahrenheit' in temperature && Number.isFinite(temperature.fahrenheit) ? String(temperature.fahrenheit) + '°F'
    : temperature ? 'Not known' : '';
  return (
    <Widget title={room} icon={devices.some(d => d.kind === 'leak') ? Droplets : temperature ? Thermometer : Lamp} className="house-room"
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
