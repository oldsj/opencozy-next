import { label, members, placed, type Camera, type Device, type Entry, type Snapshot } from './client';
import { entrances, type Entrance } from './doors';

// All names, device references and room membership stay on the local side.
export type HouseItem = { key: string; title: string } & (
  | { kind: 'door'; entrance: Entrance }
  | { kind: 'garage' | 'alarm' | 'device'; device: Device }
  | { kind: 'room'; devices: Device[] }
  | { kind: 'group'; id: string; devices: Device[] }
  | { kind: 'camera'; camera: Camera }
  | { kind: 'cameras'; cameras: Camera[] }
);

const simple = new Set(['fan', 'light', 'plug', 'switch', 'leak', 'temperature']);
const order: HouseItem['kind'][] = ['door', 'garage', 'alarm', 'cameras', 'room', 'group', 'device', 'camera'];

/** What is in the house for this screen: by the ID of a card, for the whole house, and to choose from. */
export function inventory(view: Snapshot) {
  const doors = entrances(view.devices).map(entrance => ({
    key: entrance.id, title: entrance.title, kind: 'door' as const, entrance,
  }));
  const rest = view.devices.filter(d => simple.has(d.kind));

  function one(device: Device): HouseItem | undefined {
    const { kind, name } = device;
    // A card made for the sensor shows the whole door, once it has a lock too.
    if (kind === 'lock' || kind === 'door') return doors.find(({ entrance }) => entrance.lock === device || entrance.sensor === device);
    if (kind === 'garage' || kind === 'alarm') return { kind, key: kind + '-' + name, title: label(device), device };
    return simple.has(kind) ? { kind: 'device', key: 'device-' + name, title: placed(device), device } : undefined;
  }

  function find(entry: Entry): HouseItem | undefined {
    if (entry.is === 'device') {
      const device = view.devices.find(d => d.name === entry.name);
      return device && one(device);
    }
    if (entry.is === 'camera') {
      const camera = view.cameras.find(c => c.name === entry.name);
      return camera && { key: 'camera-' + camera.name, title: label(camera), kind: 'camera', camera };
    }
    if (entry.is === 'cameras') {
      return view.cameras.length ? { key: 'cameras', title: 'Cameras', kind: 'cameras', cameras: view.cameras } : undefined;
    }
    if (entry.is === 'group') {
      const { id, label: title } = entry;
      const devices = members(view, entry);
      return devices.length ? { key: 'group-' + id, title, kind: 'group', id, devices } : undefined;
    }
    const devices = rest.filter(d => d.room === entry.name);
    return devices.length ? { key: 'room-' + entry.name, title: entry.name, kind: 'room', devices } : undefined;
  }

  const catalog = new Map<string, HouseItem>();
  const named = new Set<string>();
  for (const entry of view.catalog) {
    const item = find(entry);
    if (item) catalog.set(entry.id, item);
    if (entry.is === 'device') named.add(entry.name);
  }
  const listed = [...catalog.values()];

  // A door, garage door or alarm is never left out of the whole house. One
  // that is seen only in half has no card of its own, and says "Not known".
  const items: HouseItem[] = [
    ...doors, ...view.devices.filter(d => d.kind === 'garage' || d.kind === 'alarm').flatMap(d => one(d) ?? []),
    ...listed.filter(item => item.kind === 'cameras'), ...listed.filter(item => item.kind === 'room'),
  ];
  const elsewhere = rest.filter(d => !d.room && named.has(d.name));
  if (elsewhere.length) items.push({ key: 'room', title: 'Other', kind: 'room', devices: elsewhere });

  // A whole door is offered once, by its lock.
  const sensors = new Set(doors.flatMap(({ entrance }) => entrance.lock && entrance.sensor ? [entrance.sensor.name] : []));
  const choices = view.catalog.filter(entry => catalog.has(entry.id) && !(entry.is === 'device' && sensors.has(entry.name)))
    .map(({ id }) => id);
  const rank = (id: string) => order.findIndex(kind => kind === catalog.get(id)?.kind);
  return { catalog, items, choices: choices.sort((a, b) => rank(a) - rank(b)) };
}
