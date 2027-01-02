import { CalendarCheck, Clock } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';

import { ProgressBar, Widget, profileClass } from '@app/design';
import { dateLabel, timeIn, useFamilyTime } from '../offline/clock';
import { Layout } from '../routes/Layout';
import type { House, PlanData, Plans } from './client';
import { useHouse } from './house';

// One request for the two cards, only while this parent's page is on screen.
// No query cache. The reader decides the age, even if the clocks disagree.
function usePlans(house: House, owner: string) {
  const [plans, set] = useState<Plans>({ status: 'loading' });
  useEffect(() => {
    const controller = new AbortController();
    let next: ReturnType<typeof setTimeout>;
    let expiry: ReturnType<typeof setTimeout>;
    let expires = Infinity;
    let busy = false;
    function expire() {
      if (Date.now() >= expires) {
        set(previous => previous.status === 'ready'
          ? { status: 'unknown', last_ok: previous.last_ok, age_seconds: 3600 } : previous);
      }
    }
    async function read() {
      if (busy) return;
      busy = true;
      clearTimeout(next);
      let delay = 30_000;
      const started = Date.now();
      try {
        const answer = await house.plans(owner, controller.signal);
        if (controller.signal.aborted) return;
        clearTimeout(expiry);
        set(answer);
        if (answer.status === 'loading') delay = 3000;
        if (answer.status === 'ready') {
          expires = started + (3600 - answer.age_seconds) * 1000;
          expiry = setTimeout(expire, Math.max(0, expires - Date.now()));
        }
      } catch {
        if (controller.signal.aborted) return;
        set(previous => previous.status === 'ready' ? { ...previous, stale: true }
          : previous.status === 'loading' ? { status: 'unknown', last_ok: null, age_seconds: null } : previous);
      } finally {
        busy = false;
        if (!controller.signal.aborted) next = setTimeout(() => void read(), delay);
      }
    }
    function wake() {
      expire();
      if (!document.hidden) void read();
    }
    next = setTimeout(() => void read());
    document.addEventListener('visibilitychange', wake);
    window.addEventListener('pageshow', wake);
    return () => {
      controller.abort();
      clearTimeout(next);
      clearTimeout(expiry);
      document.removeEventListener('visibilitychange', wake);
      window.removeEventListener('pageshow', wake);
    };
  }, [house, owner]);
  return plans;
}

function Tasks({ data }: { data: PlanData }) {
  const list = useRef<HTMLDivElement>(null);
  const [rows, fit] = useState(6);
  useLayoutEffect(() => {
    const grid = list.current;
    const first = grid?.firstElementChild;
    if (!grid || !first) return;
    function measure() {
      if (!grid || !first) return;
      const height = first.getBoundingClientRect().height;
      const gap = parseFloat(getComputedStyle(grid).rowGap);
      // Keep room for the second widget as type and screen size change.
      if (height > 0) fit(Math.max(5, Math.floor((window.innerHeight * 0.26 + gap) / (height + gap))));
    }
    const observer = new ResizeObserver(measure);
    observer.observe(first);
    window.addEventListener('resize', measure);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [data]);
  const tasks = [...data.overdue, ...data.today];
  if (!tasks.length) return <p>Nothing left for today</p>;
  const count = tasks.length + data.more;
  const visible = Math.min(tasks.length, count > rows ? rows - 1 : rows);
  return (
    <div ref={list} className="grid grid-cols-1 gap-3">
      {tasks.slice(0, visible).map(({ title, minute }, index) => (
        <p key={index} className={index < data.overdue.length ? 'flex text-danger-ink' : 'flex items-baseline gap-x-3'}>
          {index < data.overdue.length
            ? <span className="shrink-0"><strong>Overdue</strong> ·&nbsp;</span>
            : <small className="min-w-20 shrink-0 text-muted-foreground">{minute === null ? 'Anytime' : timeIn('UTC', minute * 60_000)}</small>}
          <bdi className="line-clamp-2 wrap-anywhere" title={title}>{title}</bdi>
        </p>
      ))}
      {count > visible && <p className="text-muted-foreground">and {count - visible} more</p>}
    </div>
  );
}

const hours = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 });

function Hours({ data }: { data: PlanData }) {
  if (!data.projects.length) return <p>No projects with goals</p>;
  return (
    <div className="grid grid-cols-1 gap-3">
      {data.projects.map(({ name, minutes, goal_hours: goal }, index) => (
        <div key={index}>
          <p className="flex flex-wrap justify-between gap-1">
            <bdi className="wrap-anywhere">{name}</bdi>
            <small>{hours.format(minutes / 60)} of {hours.format(goal)} hr{minutes > goal * 60 && ' · Over goal'}</small>
          </p>
          <ProgressBar className={profileClass('teal')} value={minutes} max={goal * 60} label={name} />
        </div>
      ))}
    </div>
  );
}

export function PlanCards({ owner, kinds }: { owner: string; kinds: ('tasks' | 'hours')[] }) {
  const { house } = useHouse();
  const plans = usePlans(house, owner);
  const time = useFamilyTime();
  const data = plans.status === 'ready' ? plans.data : undefined;
  const message = plans.status === 'loading' ? 'Checking Todoist…'
    : plans.status === 'ready' && !plans.stale ? undefined
    : plans.last_ok ? 'Todoist hasn’t answered since ' + time(plans.last_ok)
    : 'Todoist hasn’t answered yet';
  const title = data && data.start !== 'week' ? 'Work since ' + dateLabel(data.start) : 'Work this week';
  return <Layout cards={kinds.map(kind => ({
    id: kind, size: 'full',
    content: (
      <Widget title={kind === 'tasks' ? 'Today' : title} icon={kind === 'tasks' ? CalendarCheck : Clock}
        footer={data && message && <span className="text-attention-ink">{message}</span>}>
        {data ? kind === 'tasks' ? <Tasks data={data} /> : <Hours data={data} /> : <p>{message}</p>}
      </Widget>
    ),
  }))} />;
}
