import { useQuery } from '@tanstack/react-query';
import { DoorClosed, DoorOpen, Droplets, House, Thermometer, WashingMachine, type LucideIcon } from 'lucide-react';

import { Reading, Widget, type ReadingStatus } from '@app/design';

import { client } from '../api/client';
import type { components } from '../api/schema.gen';
import { usePoll } from '../offline/on-device';
import { keep } from '../offline/saved';
import { clockSkew, useTicking } from './tv';

export type HomeTile = components['schemas']['HomeTile'];

const kinds: Record<HomeTile['kind'], { icon: LucideIcon; unit?: string; words?: Record<string, string> }> = {
  celsius: { icon: Thermometer, unit: '°C' },
  fahrenheit: { icon: Thermometer, unit: '°F' },
  humidity: { icon: Droplets, unit: '%' },
  door: { icon: DoorClosed, words: { open: 'Open', closed: 'Closed' } },
  appliance: { icon: WashingMachine, words: { on: 'Running', off: 'Off' } },
};

/** "4:02 PM", with the day when it isn't today. */
export function asOf(iso: string, now: number): string {
  const at = new Date(iso);
  const day = at.toDateString() === new Date(now).toDateString() ? {} : ({ month: 'short', day: 'numeric' } as const);
  return at.toLocaleString(undefined, { ...day, hour: 'numeric', minute: '2-digit' });
}

interface TileReading {
  label: string;
  icon: LucideIcon;
  value: string;
  unit?: string | undefined;
  status?: ReadingStatus;
  note?: string;
  tone?: 'neutral' | 'attention';
}

/** A tile's value in words, and its age once it is old. `now` is the server's clock. */
export function readingOf(tile: HomeTile, now: number): TileReading {
  const { icon, unit, words } = kinds[tile.kind];
  if (tile.value === undefined || !tile.at) return { label: tile.label, icon, value: '–', status: 'stale', note: 'Nothing sent yet' };
  const old = tile.oldAt !== undefined && now >= Date.parse(tile.oldAt);
  return {
    label: tile.label,
    icon: tile.value === 'open' ? DoorOpen : icon,
    value: words?.[tile.value] ?? tile.value,
    unit,
    ...(old ? { status: 'stale', note: `Old: from ${asOf(tile.at, now)}` } : { tone: tile.value === 'open' ? 'attention' : 'neutral' }),
  };
}

// The home tiles on the wall display: values the house sent, only to look at. Nothing without tiles.
export function DisplayHome() {
  const home = useQuery({
    queryKey: ['display', 'home'],
    queryFn: async () => {
      const { data } = await client.GET('/home/tiles');
      if (!data) throw new Error('The home tiles could not be loaded.');
      return { ...data, skew: clockSkew(data.serverTime, Date.now()) };
    },
    refetchInterval: usePoll(5 * 60_000),
    ...keep,
  }).data;
  const now = useTicking(Boolean(home?.tiles.length));
  if (!home?.tiles.length) return null;
  return (
    <Widget title="Home" icon={House}>
      <div className="oc-readings">
        {home.tiles.map((t) => (
          <Reading key={t.id} {...readingOf(t, now + home.skew)} />
        ))}
      </div>
    </Widget>
  );
}
