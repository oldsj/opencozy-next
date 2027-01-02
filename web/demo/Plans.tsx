import { Footprints } from 'lucide-react';
import { Widget } from '@app/design';

import type { Plans } from '../src/house/client';

export type Example = 'usual' | 'many' | 'done' | 'over' | 'stale' | 'unknown';

export function plans(example: Example, chosenAt: number): Plans {
  const now = Date.now();
  const heard = example === 'unknown' ? chosenAt - 65 * 60_000 : example === 'stale' ? chosenAt - 14 * 60_000 : now;
  const last = { last_ok: new Date(heard).toISOString(), age_seconds: Math.floor((now - heard) / 1000) };
  if (last.age_seconds >= 3600) return { ...last, status: 'unknown' };
  const today = [
    { minute: 16 * 60 + 45, title: 'Send the garden plan' },
    { minute: 17 * 60 + 30, title: 'Pick up the library books' },
    { minute: 19 * 60, title: 'Order seeds' },
    { minute: 20 * 60 + 15, title: 'Pack for tomorrow' },
  ];
  if (example === 'many') {
    for (const title of ['Check the trail', 'Clean the brushes', 'Fold the maps', 'Print labels', 'Water the seedlings', 'Find a frame']) {
      today.push({ minute: 21 * 60, title });
    }
  }
  return {
    ...last, status: 'ready', stale: example === 'stale',
    data: {
      overdue: example === 'done' ? [] : [{ minute: null, title: 'Return the paint samples' }],
      today: example === 'done' ? [] : today, more: 0, start: 'week',
      projects: [
        { name: 'Trail map', minutes: example === 'over' ? 810 : 480, goal_hours: 12 },
        { name: 'Field guide', minutes: 300, goal_hours: 10 },
        { name: 'Signs', minutes: 180, goal_hours: 4 },
      ],
    },
  };
}

export const training = (
  <Widget title="Today’s training" icon={Footprints}>
    <div className="flex flex-wrap justify-between gap-2">
      <strong>Easy run</strong><span>3.2 mi · 32 min</span><span>Next at 6:30 PM · Stretch for 10 min</span>
    </div>
  </Widget>
);
