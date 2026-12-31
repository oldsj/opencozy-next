import { Link, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useState, type SyntheticEvent } from 'react';
import { CalendarDays, CalendarPlus } from 'lucide-react';

import {
  Button,
  CheckCircle,
  ConfirmDialog,
  EmptyState,
  Field,
  Input,
  List,
  ListRow,
  Notice,
  PageHeader,
  ProfileAvatar,
  profileColors,
  Section,
  SegmentedControl,
  Sheet,
  TwoColumns,
  ListDetail,
  Tag,
} from '@app/design';

import { APP_NAME } from '../app-name';
import { $api, errorCode, errorMessage, idempotencyKey, useAttempts } from '../api/client';
import { EditSheet, useOpenEditor, useChanged, useDiscard } from '../edits';
import { RouterButtonLink } from '../link';
import type { components } from '../api/schema.gen';
import { asOf } from './display-home';
import { HOUSE_KEY } from './home-tiles';
import { GoogleAccounts, googleOutcomeText, useConnectGoogle, type GoogleOutcome } from './calendar-google';

type CalendarEvent = components['schemas']['CalendarEvent'];
type CalendarSource = components['schemas']['CalendarSource'];
type ErrorCode = components['schemas']['CalendarErrorCode'];
type Color = CalendarSource['color'];

// Sync errors, one sentence each for adults.
export const calendarErrorText: Record<ErrorCode, string> = {
  timeout: `The calendar took too long to answer. ${APP_NAME} will try again soon.`,
  not_found: 'The calendar address no longer exists. Check the link, or remove it.',
  access_denied: 'The calendar refused access. It may have been made private.',
  too_large: 'The calendar is too big to load. Try a calendar with fewer past events.',
  invalid_calendar: `That address isn’t a calendar ${APP_NAME} can read.`,
  too_many_events: `The calendar has more events than ${APP_NAME} can show. Older ones were left out.`,
  rate_limited: `The provider asked ${APP_NAME} to slow down. It will try again later.`,
  house_silent: 'Nothing has come from home for a while. Check what sends it.',
  token_expired: 'The sign-in has expired. Sign in again to keep it up to date.',
};

const providerLabels: Record<CalendarSource['provider'], string> = { ics: 'Calendar link', google: 'Google', house: 'From home' };
const colorNames: Record<Color, string> = { rose: 'Rose', sage: 'Sage', sky: 'Sky', butter: 'Butter', lilac: 'Lilac', peach: 'Peach', teal: 'Teal', sand: 'Sand' };

/** A household day (YYYY-MM-DD) as words, with no time zone shift. */
export function dayLabel(date: string, opts: Intl.DateTimeFormatOptions = { weekday: 'long', month: 'short', day: 'numeric' }) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y ?? 2000, (m ?? 1) - 1, d ?? 1)).toLocaleDateString(undefined, { ...opts, timeZone: 'UTC' });
}

export function addDays(date: string, days: number) {
  const [y, m, d] = date.split('-').map(Number);
  return new Date(Date.UTC(y ?? 2000, (m ?? 1) - 1, (d ?? 1) + days)).toISOString().slice(0, 10);
}

/** Today in the household's time zone. */
export function todayIn(zone: string) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

/** "3:30 PM" from an RFC3339 time already in household time. */
function clock(iso: string): string {
  const [h = 0, m = 0] = iso.slice(11, 16).split(':').map(Number);
  const hour = h % 12 === 0 ? 12 : h % 12;
  return `${String(hour)}:${String(m).padStart(2, '0')} ${h < 12 ? 'AM' : 'PM'}`;
}

/** When an event happens, as one short line. All-day ends are exclusive. */
export function when(e: Pick<CalendarEvent, 'allDay' | 'start' | 'end'>): string {
  if (!e.allDay) return `${clock(e.start)} – ${clock(e.end)}`;
  const last = addDays(e.end, -1);
  return last === e.start ? 'All day' : `All day · until ${dayLabel(last, { weekday: 'short' })}`;
}

/** "Family as of 4:02 PM", for calendars whose events may be old. */
export const outdatedLabel = (list: components['schemas']['OutdatedCalendar'][]) =>
  list.map((o) => (o.lastSyncAt ? `${o.calendar.name} as of ${asOf(o.lastSyncAt, Date.now())}` : `${o.calendar.name}, never updated`)).join('; ');

export const titleOf = (e: Pick<CalendarEvent, 'title'>) => e.title ?? 'Busy';

function useChildren() {
  const children = $api.useQuery('get', '/children');
  const all = children.data?.items ?? [];
  return { all, live: all.filter((c) => !c.archived), name: (id: string) => all.find((c) => c.id === id)?.name ?? 'A child' };
}

// Manage: the week's events from the followed calendars, by day.
export function CalendarPage() {
  const household = $api.useQuery('get', '/household');
  const [start, setStart] = useState<string | undefined>(undefined);
  const zone = household.data?.timeZone;
  const from = start ?? (zone ? todayIn(zone) : undefined);
  const to = from ? addDays(from, 7) : undefined;
  const events = $api.useQuery('get', '/calendar', { params: { query: { from: from ?? '', to: to ?? '' } } }, { enabled: from !== undefined });
  const kids = useChildren();

  const days = from ? Array.from({ length: 7 }, (_, i) => addDays(from, i)) : [];
  // An event shows on its first day in the week (one that began earlier, on the first day).
  const byDay = new Map<string, CalendarEvent[]>();
  for (const e of events.data?.events ?? []) {
    const d = from && e.start.slice(0, 10) < from ? from : e.start.slice(0, 10);
    byDay.set(d, [...(byDay.get(d) ?? []), e]);
  }
  const today = zone ? todayIn(zone) : undefined;

  const schedule = days.map((d) => {
    const list = byDay.get(d);
    if (!list?.length) return null;
    return (
      <Section key={d} title={d === today ? 'Today' : d === (today && addDays(today, 1)) ? 'Tomorrow' : dayLabel(d)}>
        <List aria-label={dayLabel(d)}>
          {list.map((e) => (
            <ListRow
              key={e.id}
              stackOnNarrow
              leading={<ProfileAvatar name={e.calendar.name} color={e.calendar.color} size="small" aria-hidden="true" />}
              title={<Link to="/calendar/events/$eventId" params={{ eventId: e.id }}>{titleOf(e)}</Link>}
              meta={[when(e), e.calendar.name, e.location, e.children.length ? `for ${e.children.map(kids.name).join(', ')}` : null].filter(Boolean).join(' · ')}
              trailing={e.status === 'tentative' ? <Tag>Maybe</Tag> : undefined}
            />
          ))}
        </List>
      </Section>
    );
  }).filter((day) => day !== null);
  // Keep whole days together, in reading order. The week controls lead the first column.
  const middle = Math.max(1, Math.floor(schedule.length / 2));
  return (
    <TwoColumns secondary={schedule.slice(middle)}>
      <PageHeader
        title="Calendar"
        description={from ? `${dayLabel(from)} to ${dayLabel(addDays(from, 6))}.` : undefined}
        actions={
          from && (
            <>
              <Button onClick={() => { setStart(addDays(from, -7)); }}>Previous week</Button>
              <Button onClick={() => { setStart(addDays(from, 7)); }}>Next week</Button>
              <RouterButtonLink to="/calendars" variant="quiet">Calendars</RouterButtonLink>
            </>
          )
        }
      />
      {events.error && <Notice tone="error">{errorMessage(events.error)}</Notice>}
      {events.data && events.data.outdated.length > 0 && <Notice tone="attention">{`These events may be old: ${outdatedLabel(events.data.outdated)}.`}</Notice>}
      {events.isSuccess && events.data.events.length === 0 && (
        <EmptyState variant="surface" icon={CalendarDays} title="Nothing this week" description="Events from the calendars you follow show here." />
      )}
      {schedule.slice(0, middle)}
    </TwoColumns>
  );
}

// Manage: one event, with its description, and who it's for.
export function CalendarEventPage({ eventId }: { eventId: string }) {
  const queryClient = useQueryClient();
  const event = $api.useQuery('get', '/calendar/events/{eventId}', { params: { path: { eventId } } });
  const kids = useChildren();
  const assign = $api.useMutation('put', '/calendar/events/{eventId}/children', {
    onSuccess: () => Promise.all([
      queryClient.invalidateQueries({ queryKey: ['get', '/calendar/events/{eventId}'] }),
      queryClient.invalidateQueries({ queryKey: ['get', '/calendar'] }),
    ]),
  });
  const attempts = useAttempts();
  const [picked, setPicked] = useState<string[] | null>(null);
  const [asking, setAsking] = useState(false);
  const [scope, setScope] = useState<'series' | 'occurrence'>('series');

  const changed = picked !== null && (picked.length !== event.data?.children.length || picked.some((id) => !event.data?.children.includes(id)));
  useChanged(changed);
  const cancel = useDiscard(changed, () => { setPicked(null); });

  if (event.error) return <Notice tone="error">{errorMessage(event.error)}</Notice>;
  const e = event.data;
  if (!e) return null;
  const chosen = picked ?? e.children;
  const title = titleOf(e);

  const save = (s: 'series' | 'occurrence') => {
    const body = { children: chosen, scope: s };
    const attempt = JSON.stringify([eventId, body]);
    assign.mutate(
      { params: { ...attempts.params(attempt), path: { eventId } }, body },
      { onSettled: attempts.settleIfAnswered(attempt), onSuccess: () => { setPicked(null); setAsking(false); } },
    );
  };

  const assignment = (
      <Section title="For" description="Shown on their cards and the wall display.">
        <List aria-label="Children">
          {kids.live.map((c) => (
            <ListRow
              key={c.id}
              leading={<ProfileAvatar name={c.name} color={c.color} size="small" aria-hidden="true" />}
              title={c.name}
              trailing={
                <CheckCircle
                  checked={chosen.includes(c.id)}
                  label={`${title} is for ${c.name}`}
                  disabled={picked === null}
                  onClick={() => { setPicked(chosen.includes(c.id) ? chosen.filter((x) => x !== c.id) : [...chosen, c.id]); }}
                />
              }
            />
          ))}
        </List>
        {assign.error && !asking && <Notice tone="error">{errorMessage(assign.error)}</Notice>}
        <div className="mt-4 flex gap-3">
          {picked === null ? (
            <Button onClick={() => { setPicked(e.children); assign.reset(); }}>Change who it’s for</Button>
          ) : (
            <>
              <Button onClick={cancel}>Cancel</Button>
              <Button variant="primary" disabled={assign.isPending} onClick={() => { if (e.recurring) setAsking(true); else save('series'); }}>
                Save
              </Button>
            </>
          )}
        </div>
      </Section>
  );
  return (
    <TwoColumns secondary={assignment}>
      <PageHeader
        title={title}
        description={`${dayLabel(e.start.slice(0, 10))} · ${when(e)} · ${e.calendar.name}${e.recurring ? ' · repeats' : ''}`}
        actions={<RouterButtonLink to="/calendar" variant="quiet">Back to calendar</RouterButtonLink>}
      />
      {e.location ? <p className="m-0">{e.location}</p> : null}
      {e.description ? <p className="m-0 whitespace-pre-line">{e.description}</p> : null}
      <Sheet
        open={asking}
        onClose={() => { setAsking(false); }}
        title={`Save who ${title} is for?`}
        description={`${title} repeats.`}
        footer={
          <>
            <Button onClick={() => { setAsking(false); }}>Cancel</Button>
            <Button variant="primary" disabled={assign.isPending} onClick={() => { save(scope); }}>Save</Button>
          </>
        }
      >
        <div className="grid gap-4">
          <SegmentedControl
            label="Apply to"
            value={scope}
            onChange={setScope}
            options={[
              { value: 'occurrence', label: 'Just this one' },
              { value: 'series', label: 'Every time' },
            ]}
          />
          {assign.error && <Notice tone="error">{errorMessage(assign.error)}</Notice>}
        </div>
      </Sheet>
    </TwoColumns>
  );
}

interface SourceForm {
  id?: string;
  version?: number;
  name: string;
  url: string;
  /** For a calendar the house sends: the name it sends it under. */
  key?: string;
  color: Color;
  showOnDisplay: boolean;
}

const syncedLabel = (s: CalendarSource) =>
  s.lastSyncAt === undefined ? 'Not synced yet' : `Synced ${new Date(s.lastSyncAt).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}`;

// Manage: the followed calendars, their sync state, adding a calendar link, and Google accounts. A
// link's address is write-only: it is never shown again. Google sends an adult back here with
// ?google=<outcome>&connection=<id>: a new account opens its calendar picker, anything else says why.
export function CalendarsPage({ google, connection }: { google?: GoogleOutcome | undefined; connection?: string | undefined } = {}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const select = useOpenEditor();
  const [outcome] = useState(google);
  const [choose, setChoose] = useState<string | null>(google === 'connected' ? (connection ?? null) : null);
  const connectGoogle = useConnectGoogle();
  useEffect(() => {
    if (google !== undefined) void navigate({ to: '/calendars', search: {}, replace: true });
  }, [google, navigate]);
  const sources = $api.useQuery('get', '/calendars');
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ['get', '/calendars'] }),
    queryClient.invalidateQueries({ queryKey: ['get', '/calendar'] }),
  ]);
  const add = $api.useMutation('post', '/calendars', { onSuccess: refresh });
  const addHouse = $api.useMutation('post', '/calendars/house', { onSuccess: refresh });
  const update = $api.useMutation('patch', '/calendars/{calendarId}', { onSuccess: refresh });
  const remove = $api.useMutation('delete', '/calendars/{calendarId}', { onSuccess: refresh });
  const attempts = useAttempts();
  const [form, setForm] = useState<SourceForm | null>(null);
  const [removing, setRemoving] = useState<CalendarSource | null>(null);

  const list = sources.data?.calendars ?? [];
  const trouble = list.filter((s) => s.status !== 'ok');
  const open = (f: SourceForm) => {
    setForm(f);
    add.reset();
    addHouse.reset();
    update.reset();
  };
  const close = () => { setForm(null); };

  const submit = (ev: SyntheticEvent) => {
    ev.preventDefault();
    if (!form) return;
    const fields = { name: form.name.trim(), color: form.color, showOnDisplay: form.showOnDisplay };
    if (form.key !== undefined) {
      const body = { ...fields, key: form.key };
      const attempt = JSON.stringify(body);
      addHouse.mutate({ params: attempts.params(attempt), body }, { onSettled: attempts.settleIfAnswered(attempt), onSuccess: close });
      return;
    }
    if (form.id === undefined || form.version === undefined) {
      const body = { ...fields, url: form.url.trim() };
      const attempt = JSON.stringify(body);
      add.mutate({ params: attempts.params(attempt), body }, { onSettled: attempts.settleIfAnswered(attempt), onSuccess: close });
      return;
    }
    const body = { ...fields, expectedVersion: form.version };
    const attempt = JSON.stringify([form.id, body]);
    update.mutate(
      { params: { ...attempts.params(attempt), path: { calendarId: form.id } }, body },
      {
        onSettled: attempts.settleIfAnswered(attempt),
        onSuccess: close,
        onError: (error) => { if (errorCode(error) === 'version_conflict') void refresh(); },
      },
    );
  };

  const saving = add.isPending || addHouse.isPending || update.isPending;
  const saveError = add.error ?? addHouse.error ?? update.error;

  return (
    <ListDetail prompt="Choose a calendar to edit">
      <PageHeader
        title="Calendars"
        description="Choose which ones show on the wall display."
        actions={
          <>
            <Button variant="primary" onClick={select(() => { open({ name: '', url: '', color: 'sky', showOnDisplay: true }); })}>Add a calendar link</Button>
            <Button onClick={select(() => { open({ name: '', url: '', key: '', color: 'teal', showOnDisplay: true }); })}>Add one from home</Button>
            <RouterButtonLink to="/calendar" variant="quiet">Calendar</RouterButtonLink>
          </>
        }
      />
      {outcome && outcome !== 'connected' && <Notice tone="attention">{googleOutcomeText[outcome]}</Notice>}
      {trouble.length > 0 && (
        <Notice tone="attention" title={trouble.length === 1 ? '1 calendar needs attention' : `${String(trouble.length)} calendars need attention`}>
          {trouble.map((s) => s.name).join(', ')}: see below.
        </Notice>
      )}
      {list.length ? (
        <Section title="Connected" count={list.length}>
          <List aria-label="Calendars">
            {list.map((s) => (
              <ListRow
                key={s.id}
                action={{
                  label: `Edit ${s.name}`,
                  current: form?.id === s.id,
                  onClick: select(() => { open({ id: s.id, version: s.version, name: s.name, url: '', color: s.color, showOnDisplay: s.showOnDisplay }); }),
                }}
                leading={<ProfileAvatar name={s.name} color={s.color} size="small" aria-hidden="true" />}
                title={s.name}
                meta={
                  <>
                    {[providerLabels[s.provider], s.houseKey, s.showOnDisplay ? 'On the wall display' : 'Adults only', s.madeBy && `added by ${s.madeBy.name}`, syncedLabel(s)].filter(Boolean).join(' · ')}
                    {s.error ? <span className="mt-1 block">{calendarErrorText[s.error]}</span> : null}
                  </>
                }
                trailing={
                  <>
                    {s.status === 'error' ? <Tag tone="error">Not updating</Tag> : null}
                    {s.status === 'needs_reauth' && s.provider === 'google' ? (
                      <Button variant="primary" aria-label={`Sign in again: ${s.name}`} disabled={connectGoogle.pending} onClick={connectGoogle.start}>
                        Sign in again
                      </Button>
                    ) : null}
                  </>
                }
              />
            ))}
          </List>
        </Section>
      ) : (
        sources.isSuccess && <EmptyState variant="surface" icon={CalendarPlus} title="No calendars yet" description="Add a calendar link from school, a club or your own calendar app, or connect Google." />
      )}
      <GoogleAccounts choose={choose} onChoose={setChoose} usedColors={list.map((s) => s.color)} />
      {connectGoogle.error && <Notice tone="error">{errorMessage(connectGoogle.error)}</Notice>}

      <EditSheet
        key={form?.id ?? (form?.key === undefined ? 'link' : 'home')}
        draft={form}
        open={form !== null}
        onClose={close}
        title={form?.id ? `Edit ${form.name}` : form?.key === undefined ? 'Add a calendar link' : 'Add a calendar from home'}
        description={form?.id ? undefined : form?.key === undefined ? 'Paste the private address from the calendar’s sharing settings. Events marked private there show as “Busy”.' : 'For a calendar only your home can read, such as iCloud. Something there sends its titles and times, with a key of its own from Connections.'}
        destructive={form?.id && (
              <Button variant="danger" onClick={() => { const s = list.find((x) => x.id === form.id); if (s) setRemoving(s); }}>
                Remove…
              </Button>
        )}
        footer={
          <>
            <Button variant="primary" type="submit" form="calendar-source" disabled={saving}>
              {form?.id ? 'Save' : 'Add calendar'}
            </Button>
          </>
        }
      >
        {form && (
          <form id="calendar-source" onSubmit={submit} className="grid gap-4" aria-label={form.id ? 'Edit calendar' : 'Add a calendar'}>
            <Input label="Name" maxLength={80} value={form.name} onChange={(e) => { setForm({ ...form, name: e.target.value }); }} required />
            {form.key !== undefined && (
              <Input label="Sent as" hint="The name your home sends it under." placeholder="family" value={form.key} onChange={(e) => { setForm({ ...form, key: e.target.value }); }} {...HOUSE_KEY} required />
            )}
            {form.id === undefined && form.key === undefined && (
              <Input
                label="Calendar address"
                type="url"
                inputMode="url"
                maxLength={2048}
                hint={`Starts with https:// or webcal://. ${APP_NAME} never shows it again.`}
                value={form.url}
                onChange={(e) => { setForm({ ...form, url: e.target.value }); }}
                required
                autoComplete="off"
              />
            )}
            <Field label="Color" htmlFor="calendar-color">
              <select id="calendar-color" value={form.color} onChange={(e) => { const c = profileColors.find((x) => x === e.target.value); if (c) setForm({ ...form, color: c }); }}>
                {profileColors.map((c) => (
                  <option key={c} value={c}>{colorNames[c]}</option>
                ))}
              </select>
            </Field>
            <SegmentedControl
              label="Who sees it"
              value={form.showOnDisplay ? 'display' : 'adults'}
              onChange={(v) => { setForm({ ...form, showOnDisplay: v === 'display' }); }}
              options={[
                { value: 'display', label: 'On the wall display' },
                { value: 'adults', label: 'Adults only' },
              ]}
            />
            {saveError && <Notice tone="error">{errorMessage(saveError)}</Notice>}
          </form>
        )}
      </EditSheet>

      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove ${removing.name}?` : ''}
        description={`Its events leave ${APP_NAME}, along with who they were for. To have it back, add it again.`}
        confirmLabel="Remove"
        tone="danger"
        pending={remove.isPending}
        error={remove.error ? errorMessage(remove.error) : undefined}
        onCancel={() => { setRemoving(null); remove.reset(); }}
        onConfirm={() => {
          if (!removing) return;
          remove.mutate(
            { params: { ...idempotencyKey(), path: { calendarId: removing.id }, query: { expectedVersion: removing.version } } },
            { onSuccess: () => { setRemoving(null); close(); } },
          );
        }}
      />
    </ListDetail>
  );
}
