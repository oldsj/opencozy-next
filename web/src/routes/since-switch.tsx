import { List, ListRow, Notice, PageHeader, pointsLabel, Section, Tag, TwoColumns } from '@app/design';

import { $api, errorMessage } from '../api/client';
import type { components } from '../api/schema.gen';
import { dayLabel } from './calendar';

type Changed = components['schemas']['SinceSwitchChild'];
type ThenAndNow = components['schemas']['ThenAndNow'];

/** "1 hr 5 min 30 sec": to the second, because the other app has to end up with the same. */
export function exactTime(seconds: number): string {
  const parts = [[Math.floor(seconds / 3600), 'hr'], [Math.floor(seconds / 60) % 60, 'min'], [seconds % 60, 'sec']] as const;
  return parts.filter(([count]) => count > 0).map(([count, unit]) => `${String(count)} ${unit}`).join(' ') || '0 min';
}

// For the way back to the app a family had before: what to enter there by hand. It works also while this
// server has stopped for them, so it asks for nothing else.
export function SinceSwitchPage() {
  const since = $api.useQuery('get', '/household/since-switch', {}, { retry: false });
  return (
    <TwoColumns secondary={since.data?.children.map((child) => <Child key={child.id} child={child} />)}>
      <PageHeader
        title="Changed since the switch"
        description="If you go back to the app you had before, enter this there by hand."
      />
      {since.isError && <Notice tone="error">{errorMessage(since.error)}</Notice>}
      {since.data && (
        <div className="grid gap-8">
          <Notice title={`The first day here was ${dayLabel(since.data.firstDay)}.`}>
            Below is what was done in the last seven days, and everything that still waits for a parent. The points of what is marked “Paid” are in the numbers already, so don’t tick it again in the other app. What is marked “Not paid yet” isn’t in them: if it was done, add its points there too.
          </Notice>
        </div>
      )}
    </TwoColumns>
  );
}

function Child({ child }: { child: Changed }) {
  const waiting = child.done.reduce((all, one) => (one.paid ? all : all + one.points), 0);
  return (
    <Section title={child.name} description={child.isNew ? 'Added here. The other app doesn’t know them.' : undefined}>
      <div className="grid gap-4">
        {child.running && <Notice tone="attention">Screen time is running. Wait until it has ended: the numbers still change.</Notice>}
        <List aria-label={`${child.name}: points and time`}>
          <Difference what="Points" of={child.points} words={pointsLabel} note={waiting > 0 ? `Without ${pointsLabel(waiting)} not paid yet` : undefined} />
          <Difference what="iPad time" of={child.ipadSeconds} words={exactTime} />
          <Difference what="TV time" of={child.tvSeconds} words={exactTime} />
          {child.rewards.map(({ title, cost, approved }, at) => (
            <ListRow key={at} title={title} meta={`Not handed over yet. Its price, ${pointsLabel(cost)}, is off the points already`} trailing={<Tag tone="attention">{approved ? 'Still owed' : 'Asked for, no answer yet'}</Tag>} />
          ))}
          {child.asksForTime && <ListRow title="Asked for more iPad time" meta="Nothing was given for it yet" trailing={<Tag tone="attention">No answer yet</Tag>} />}
        </List>
        {child.done.length > 0 && (
          <List aria-label={`${child.name}: done here`}>
            {child.done.map((one, at) => (
              <ListRow
                key={at}
                title={one.title}
                meta={`${dayLabel(one.day)} · ${pointsLabel(one.points)}${one.paid ? '' : ', not in the numbers above'}`}
                trailing={one.paid ? <Tag tone="positive">Paid</Tag> : <Tag tone="attention">Not paid yet</Tag>}
              />
            ))}
          </List>
        )}
      </div>
    </Section>
  );
}

function Difference({ what, of: { then, now }, words, note }: { what: string; of: ThenAndNow; words: (count: number) => string; note?: string | undefined }) {
  const change = now - then;
  return (
    <ListRow
      title={what}
      meta={`${words(then)} at the move, ${words(now)} now${note ? `. ${note}` : ''}`}
      trailing={change === 0 ? 'No change' : <strong>{change > 0 ? `Add ${words(change)}` : `Take off ${words(-change)}`}</strong>}
    />
  );
}
