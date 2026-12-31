import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ClipboardCheck, Gift, House, LayoutDashboard, Sunrise } from 'lucide-react';
import { useEffect, useState } from 'react';

import {
  AppFrame,
  Button,
  ConnectionBanner,
  EmptyState,
  PageHeader,
  PeopleBoard,
  PersonCard,
  PointsBadge,
  Section,
  TabBar,
  Tag,
  TaskGroup, TwoColumns,
  TaskRow,
  TopBar,
} from '@app/design';
import type { TaskRowCheck } from '@app/design';

import { client, type Child, type Today, type TodayGroup, type TodayItem } from '../api/client';
import { dayIn, timeIn, useNow } from '../offline/clock';
import { DeviceNotices, NoListYet } from '../offline/notices';
import { useDevice, usePoll } from '../offline/on-device';
import { keep } from '../offline/saved';
import { useCelebration } from './celebration';
import { DisplayRewards } from './display-rewards';
import { KidTv } from './display-tv';
import { KidScreenTime, KidTimeLeft } from './screen-time-kid';
import { WallView } from './wall-view';

export const todayKey = ['display', 'today'] as const;

// `tick`: a tap the server hasn't counted yet, on its way or held until it can be sent.
function checkFor(item: TodayItem, tick: 'sending' | 'held' | undefined, onClick: () => void): TaskRowCheck {
  if (tick) return { status: tick, checked: true, label: item.title };
  if (item.state === 'open') return { status: 'open', checked: false, label: item.title, onClick };
  return { status: item.state, checked: true, label: item.title };
}

/** Which day a missed chore is from: "From Saturday", and with the date when that was over six days ago. */
function from(date: string, householdDay: string) {
  const recent = Date.parse(householdDay) - Date.parse(date) <= 6 * 24 * 60 * 60 * 1000; // both midnight in UTC
  const day = new Date(date).toLocaleDateString(undefined, { timeZone: 'UTC', ...(recent ? { weekday: 'long' } : { weekday: 'short', month: 'short', day: 'numeric' }) });
  return `From ${day}`;
}

function clock(at: Date, timeZone: string) {
  return {
    time: timeIn(timeZone, at),
    date: timeIn(timeZone, at, { weekday: 'long', month: 'long', day: 'numeric' }),
  };
}

/** What an empty list says; before the family's first day here, when chores start. */
function emptyList({ householdDay, startsOn }: Pick<Today, 'householdDay' | 'startsOn'>) {
  if (!startsOn) return { title: 'Nothing on the list today', description: 'When a routine or chore is ready, it will appear here.' };
  const first = new Date(startsOn); // midnight in UTC, like the other one
  const tomorrow = first.getTime() - Date.parse(householdDay) <= 24 * 60 * 60 * 1000;
  const day = first.toLocaleDateString(undefined, { timeZone: 'UTC', weekday: 'long', month: 'long', day: 'numeric' });
  return { title: `Chores start ${tomorrow ? 'tomorrow' : `on ${day}`}`, description: 'There’s nothing to tick here yet.' };
}

function greeting(at: Date, timeZone: string) {
  const hour = Number(new Intl.DateTimeFormat('en-GB', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(at));
  if (hour < 12) return 'Good morning';
  return hour < 18 ? 'Good afternoon' : 'Good evening';
}

// The wall display's Today: every child's routines and chores. A finished chore or routine
// waits for an adult's approval before the points land. While OpenCozy can't be reached it shows
// the saved day and holds the ticks (../offline).
//
// With `kid`, the same board on a child's own device (/kid): only their day, in their colour,
// and Rewards without "Who's choosing?".
export function TodayBoard({ household, kid }: { household: { name: string; timeZone: string }; kid?: Child | undefined }) {
  const queryClient = useQueryClient();
  const device = useDevice();
  const celebration = useCelebration(device.place, () => queryClient.getQueryData<Today>(todayKey));
  // `rewards`, or the ID of one of the wall's pages. Anything else is the first page, or the only one.
  const [tab, setTab] = useState(window.location.hash.slice(1));
  const show = (t: string) => (e: { preventDefault: () => void }) => {
    e.preventDefault();
    window.history.replaceState(null, '', t === 'today' ? '#' : `#${t}`);
    setTab(t);
  };
  // What this wall display may show, and the pages a parent chose for it.
  const session = useQuery({
    queryKey: ['display', 'session'],
    enabled: !kid,
    queryFn: async () => {
      const { data } = await client.GET('/display/session');
      if (!data) throw new Error('What this display shows could not be loaded.');
      return data;
    },
    staleTime: 5 * 60_000,
    refetchInterval: usePoll(5 * 60_000),
    ...keep,
  });
  const today = useQuery({
    queryKey: todayKey,
    queryFn: async () => {
      const { data } = await client.GET('/today');
      if (!data) throw new Error('Today could not be loaded.');
      return data;
    },
    refetchInterval: usePoll(30_000),
    ...keep,
  });

  // The server's clock, as far as it is ahead of this device's.
  const answeredAt = today.data ? Date.parse(today.data.serverTime) : 0;
  const skew = today.data ? answeredAt - today.dataUpdatedAt : 0;
  const at = Math.max(useNow() + skew, answeredAt);
  const now = clock(new Date(at), household.timeZone);
  // Midnight passed since: what is ticked now would count for yesterday, so the list goes.
  const over = today.data !== undefined && dayIn(household.timeZone, answeredAt) !== dayIn(household.timeZone, at);
  useEffect(() => {
    if (over) void queryClient.invalidateQueries();
  }, [over, queryClient]);

  // A tick for a missed chore counts for its date, whichever day it was made on since.
  const isFor = (day: string, item: TodayItem) => day === today.data?.householdDay || (item.date !== undefined && day >= item.date);
  const tickOf = (childId: string, item: TodayItem) =>
    device.ticks.some((t) => t.itemId === item.id && (t.childId ?? childId) === childId && isFor(t.day, item) && t.refused === undefined) ? (device.held ? 'held' : 'sending') : undefined;
  const groupsOf = ({ id: childId, name: childName, points }: Today['children'][number]['child'], groups: TodayGroup[]) =>
    groups.map((group) => {
      const celebrating = celebration.active.filter((a) => a.childId === childId && a.groupId === group.id);
      return (
        <TaskGroup
          key={group.id}
          title={group.title}
          icon={group.kind === 'routine' ? Sunrise : ClipboardCheck}
          status={group.pending ? undefined : group.status}
          done={group.done && !celebrating.some((a) => a.status === 'complete')}
          earned={group.done}
          pending={group.pending}
        >
          {group.items.map((item) => (
            <TaskRow
              key={item.id}
              title={item.title}
              points={item.points}
              metadata={item.date && today.data ? <Tag>{from(item.date, today.data.householdDay)}</Tag> : undefined}
              status={item.state}
              celebrate={celebrating.some((a) => a.itemId === item.id && a.status === item.state)}
              check={checkFor(item, tickOf(childId, item), () => {
                if (!today.data) return;
                const tap = { day: today.data.householdDay, itemId: item.id, title: item.title, childName, childId, ...(group.kind === 'routine' ? { routineId: group.id } : {}) };
                device.tick(tap, celebration.prepare(tap, points));
              })}
              message={item.rejectedReason}
            />
          ))}
        </TaskGroup>
      );
    });
  const mine = kid ? today.data?.children.find((c) => c.child.id === kid.id) : undefined;
  const routines = mine?.groups.filter((g) => g.kind === 'routine') ?? [];
  const chores = mine?.groups.filter((g) => g.kind === 'chores') ?? [];
  const pages = session.data?.pages ?? [];
  const page = pages.find((p) => p.id === tab) ?? pages[0];
  const pageTabs =
    pages.length > 1
      ? pages.map((p, i) => ({ href: `#${p.id}`, label: p.name, icon: i === 0 ? House : LayoutDashboard, current: tab !== 'rewards' && p === page, onClick: show(p.id) }))
      : [{ href: '#today', label: 'Today', icon: House, current: tab !== 'rewards', onClick: show('today') }];
  const updated = today.dataUpdatedAt ? clock(new Date(today.dataUpdatedAt), household.timeZone).time : undefined;
  return (
    <AppFrame
      person={kid?.color}
      contentClassName={kid ? 'flex flex-col gap-4' : ''}
      aria-busy={today.isPending || undefined}
      topBar={<TopBar time={now.time} date={now.date} householdName={kid ? `${kid.name}’s day` : household.name} sound={celebration.sound} />}
      tabBar={
        <TabBar
          items={[
            ...pageTabs,
            { href: '#rewards', label: 'Rewards', icon: Gift, current: tab === 'rewards', onClick: show('rewards') },
          ]}
        />
      }
    >
      <DeviceNotices now={at} skew={skew} timeZone={household.timeZone} />
      {device.status !== 'offline' && today.isError && (
        <ConnectionBanner
          status="stale"
          lastUpdated={updated}
          actions={<Button variant="secondary" onClick={() => void today.refetch()}>Try again</Button>}
        />
      )}
      {tab === 'rewards' ? (
        <DisplayRewards today={today.data} todayKey={todayKey} childId={kid?.id} />
      ) : kid ? (
        <>
          <PageHeader title={`${greeting(new Date(at), household.timeZone)}, ${kid.name}`} actions={<><KidTimeLeft kid={kid} /><PointsBadge points={mine?.child.points ?? 0} countFrom={mine && celebration.countFrom(kid.id, mine.child.points)} /></>} />
          {today.isPending ? (
            <p className="m-0 text-muted-foreground">Getting {kid.name}’s day…</p>
          ) : over ? (
            <NoListYet />
          ) : mine && mine.groups.length > 0 ? (
            <Section title="Your list">
              {routines.length && chores.length ? (
                <TwoColumns secondary={groupsOf(mine.child, chores)}>{groupsOf(mine.child, routines)}</TwoColumns>
              ) : groupsOf(mine.child, mine.groups)}
            </Section>
          ) : (
            <EmptyState
              variant="surface"
              {...(today.data?.startsOn ? emptyList(today.data) : { title: 'Nothing on your list today', description: 'When a routine or chore is ready, it will show up here.' })}
            />
          )}
          <TwoColumns secondary={<KidScreenTime kid={kid} />}><KidTv childId={kid.id} /></TwoColumns>
        </>
      ) : (
        <WallView
          key={page?.id ?? 'standard'}
          session={session.isLoading ? undefined : (session.data ?? null)}
          page={page}
          at={at}
          kids={today.data?.children.map((c) => c.child)}
          day={(childId) => (
            <PeopleBoard>
              {today.data?.children.filter(({ child }) => !childId || child.id === childId).map(({ child, groups }) => (
                <PersonCard
                  key={child.id}
                  name={child.name}
                  color={child.color}
                  points={child.points}
                  countFrom={celebration.countFrom(child.id, child.points)}
                  earnedToday={over ? 0 : child.earnedToday}
                  completed={over ? 0 : child.completed}
                  total={over ? 0 : child.total}
                >
                  {over ? (
                    <NoListYet />
                  ) : groups.length === 0 ? (
                    <EmptyState {...emptyList(today.data)} />
                  ) : (
                    groupsOf(child, groups)
                  )}
                </PersonCard>
              ))}
            </PeopleBoard>
          )}
        />
      )}
    </AppFrame>
  );
}
