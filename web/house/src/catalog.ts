import { label, type Camera, type Device, type Snapshot } from './client';
import { entrances, type Entrance } from './doors';

// All names, device references and room membership stay on the local side.
export type HouseItem = { key: string; title: string } & (
  | { kind: 'door'; entrance: Entrance }
  | { kind: 'room'; devices: Device[] }
  | { kind: 'camera'; camera: Camera }
  | { kind: 'cameras'; cameras: Camera[] }
  | { kind: 'rules' }
);
export type LocalList = { devices: readonly string[]; cameras: readonly string[]; rules: boolean };
const roomOf = (room?: string) => room || 'Other';

export function inventory(view: Snapshot, list?: LocalList): HouseItem[] {
  const visible = (device: Device) => !list || list.devices.includes(device.name);
  const cameras = view.cameras.filter(c => !list || list.cameras.includes(c.name));
  const items: HouseItem[] = [];
  // Pair against the complete inventory. An omitted second lock must never
  // make a shared sensor look safe to use.
  for (const entry of entrances(view.devices)) {
    if ((entry.sensor && !visible(entry.sensor)) || (entry.lock && !visible(entry.lock))) continue;
    items.push({ key: entry.id, title: entry.title, kind: 'door', entrance: entry });
  }
  if (cameras.length) items.push({ key: 'cameras', title: 'Cameras', kind: 'cameras', cameras });
  const other = view.devices.filter(d => d.kind !== 'lock' && d.kind !== 'door' && visible(d));
  for (const title of new Set([...view.rooms, ...other.map(d => roomOf(d.room))])) {
    const devices = other.filter(d => roomOf(d.room) === title);
    if (devices.length) items.push({ key: 'room-' + title, title, kind: 'room', devices });
  }
  for (const camera of cameras) items.push({ key: 'camera-' + camera.name, title: label(camera), kind: 'camera', camera });
  if (list?.rules) items.push({ key: 'rules', title: 'What ran today', kind: 'rules' });
  return items;
}
