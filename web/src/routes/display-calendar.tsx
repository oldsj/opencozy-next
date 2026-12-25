import { useQuery } from '@tanstack/react-query';
import { CalendarDays } from 'lucide-react';

import { EmptyState, List, ListRow, ProfileAvatar, Tag, Widget } from '@app/design';

import { client, type Child } from '../api/client';
import { dayIn, weekday } from '../offline/clock';
import { useDevice, usePoll } from '../offline/on-device';
import { keep } from '../offline/saved';
import { addDays, outdatedLabel, titleOf, when } from './calendar';

const SHOWN = 3; // the children’s lists need the room

// The wall display's Calendar: what's next, from now on. Seven days are saved, so it goes on while
// OpenCozy can't be reached.
export function DisplayCalendar({ at, kids }: { at: number; kids: readonly Pick<Child, 'id' | 'name' | 'color'>[] }) {
  const zone = useDevice().who?.household.timeZone ?? 'UTC';
  const today = dayIn(zone, at);
  const calendar = useQuery({
    queryKey: ['display', 'calendar'],
    queryFn: async () => {
      const { data } = await client.GET('/calendar', { params: { query: { from: today, to: addDays(today, 7) } } });
      if (!data) throw new Error('The calendar could not be loaded.');
      return data;
    },
    refetchInterval: usePoll(60_000),
    ...keep,
  }).data;
  if (!calendar) return null;
  const { events, outdated } = calendar;
  const next = events.filter((e) => (e.allDay ? e.end > today : Date.parse(e.end) > at)).slice(0, SHOWN);
  const dayOf = (start: string) => {
    const day = start.slice(0, 10);
    if (day <= today) return 'Today';
    return day === addDays(today, 1) ? 'Tomorrow' : weekday(day);
  };
  return (
    <Widget title="Calendar" icon={CalendarDays} footer={outdated.length > 0 && `May be old: ${outdatedLabel(outdated)}`}>
      {next.length === 0 ? (
        <EmptyState title="Nothing coming up" />
      ) : (
        <List aria-label="Coming up">
          {next.map((e) => (
            <ListRow
              key={e.id}
              title={titleOf(e)}
              meta={[dayOf(e.start), when(e), e.location].filter(Boolean).join(' · ')}
              trailing={
                <>
                  {e.status === 'tentative' && <Tag>Maybe</Tag>}
                  {kids.filter((k) => e.children.includes(k.id)).map((k) => <ProfileAvatar key={k.id} name={k.name} color={k.color} size="small" />)}
                </>
              }
            />
          ))}
        </List>
      )}
    </Widget>
  );
}
