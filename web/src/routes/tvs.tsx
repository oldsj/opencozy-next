import { useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useState, type SyntheticEvent } from 'react';
import { Tv } from 'lucide-react';

import {
  Button,
  Checkbox,
  CheckboxGroup,
  ChoiceGroup,
  ConfirmDialog,
  Countdown,
  DayPicker,
  EmptyState,
  Input,
  List,
  ListRow,
  Notice,
  PageHeader,
  Panel,
  ProfileAvatar,
  Section,
  SegmentedControl,
  TwoColumns,
  Tag,
} from '@app/design';

import { $api, errorMessage, useAttempts } from '../api/client';
import { EditSheet, useOpenEditor } from '../edits';
import { useFamilyTime } from '../offline/clock';
import { EditError } from './edit-error';
import { BankedTime, GiveTime } from './screen-time';
import {
  clockSkew,
  creditsNow,
  endReasonLabel,
  fromWeekdays,
  minutesLabel,
  openHours,
  openHoursLabel,
  promptSource,
  secondsUntil,
  tvTitle,
  TV_REFRESH_MS,
  useTicking,
  watcherLabel,
  whoChoices,
  type OpenDuration,
  type TvChild,
  type TvList,
  type TvState,
  type WhoChoice,
} from './tv';

const tvsKey = { queryKey: ['get', '/tvs'] };
/** The TVs, their last sessions and each child's TV time, after a change. */
const refreshTvs = (queryClient: QueryClient) =>
  Promise.all([tvsKey, { queryKey: ['get', '/tvs/history'] }, { queryKey: ['get', '/children/{childId}/tv'] }].map((key) => queryClient.invalidateQueries(key)));

/** Every TV and the children's TV time, refreshed, with the server's clock. */
export function useTvs() {
  const tvs = $api.useQuery('get', '/tvs', {}, { refetchInterval: TV_REFRESH_MS });
  const skew = clockSkew(tvs.data?.serverTime, tvs.dataUpdatedAt || Date.now());
  return { tvs, skew };
}

/** Turning off a TV someone is watching, from the TVs page or the overview. */
export function useTurnOff() {
  const queryClient = useQueryClient();
  const refresh = () => refreshTvs(queryClient);
  // The key is kept until the server answers: a tap retried after a lost answer is the same command.
  const attempts = useAttempts();
  const end = $api.useMutation('post', '/tvs/{tvId}/session/end', { onSettled: refresh });
  const turnOff = (tvId: string) => {
    const attempt = `end:${tvId}`;
    end.mutate({ params: { ...attempts.params(attempt), path: { tvId } } }, { onSettled: attempts.settleIfAnswered(attempt) });
  };
  return { turnOff, isPending: end.isPending, error: end.error };
}

/**
 * "Who's watching?" for one TV that is asking: Parents, a child (their time left, or why not),
 * Open 1 hour, Not now. One tap answers; the first answer anywhere wins.
 */
export function WhoIsWatching({ tv, kids }: { tv: TvState; kids: readonly TvChild[] }) {
  const time = useFamilyTime();
  const queryClient = useQueryClient();
  // Answered here, on the TVs page or in the inbox: both show it.
  const refresh = () => Promise.all([queryClient.invalidateQueries(tvsKey), queryClient.invalidateQueries({ queryKey: ['get', '/inbox'] })]);
  // A tap retried after a lost answer reuses its key, so the server answers it once.
  const attempts = useAttempts();
  const answer = $api.useMutation('post', '/tv-prompts/{promptId}/answer', { onSettled: refresh });
  const open = $api.useMutation('post', '/tvs/open', { onSettled: refresh });
  const prompt = tv.prompt;
  if (!prompt) return null;
  const choose = (choice: WhoChoice) => {
    if (choice === 'open') {
      const attempt = `open:${tv.id}`;
      open.mutate({ params: attempts.params(attempt), body: { tvIds: [tv.id], duration: '1h' } }, { onSettled: attempts.settleIfAnswered(attempt) });
      return;
    }
    const child = choice.startsWith('child:') ? choice.slice('child:'.length) : undefined;
    const attempt = `answer:${prompt.id}:${choice}`;
    answer.mutate(
      {
        params: { ...attempts.params(attempt), path: { promptId: prompt.id } },
        body: { expectedVersion: prompt.version, answer: child ? 'child' : (choice as 'parents' | 'not_now'), ...(child ? { childId: child } : {}) },
      },
      { onSettled: attempts.settleIfAnswered(attempt) },
    );
  };
  const error = answer.error ?? open.error;
  return (
    <div className="grid gap-3">
      <ChoiceGroup label={`Who’s watching ${tv.name}?`} busy={answer.isPending || open.isPending} onChoose={choose} choices={whoChoices(tv.id, kids, time, { open: true, notNow: true })} />
      {error && <Notice tone="error">{errorMessage(error)}</Notice>}
    </div>
  );
}

/** The TVs asking "Who's watching?" (the inbox's `tvs`), for its top. Nothing when none are. */
export function TvsAsking({ list }: { list: TvList | undefined }) {
  const time = useFamilyTime();
  const asking = list?.tvs.filter((t) => t.prompt) ?? [];
  if (!asking.length) return null;
  const kids = list?.children ?? [];
  return (
    <Section title="Who’s watching?" count={asking.length} description="These TVs are on, and stay offline until you choose.">
      <List aria-label="TVs asking who’s watching">
        {asking.map((tv) => (
          <ListRow key={tv.id} title={tvTitle(tv)} meta={tv.prompt ? `${promptSource(tv.prompt)} at ${time(tv.prompt.createdAt)}` : undefined}>
            <WhoIsWatching tv={tv} kids={kids} />
          </ListRow>
        ))}
      </List>
    </Section>
  );
}

interface TvForm {
  id?: string;
  version?: number;
  name: string;
  room: string;
  key?: string;
  hours: boolean;
  start: string;
  end: string;
  days: number[];
}

const emptyTv: TvForm = { name: '', room: '', hours: false, start: '21:00', end: '07:00', days: [] };
const formOf = (t: TvState): TvForm => ({
  id: t.id,
  version: t.version,
  name: t.name,
  room: t.room ?? '',
  key: t.key,
  hours: t.openHours !== null,
  start: t.openHours?.start ?? '21:00',
  end: t.openHours?.end ?? '07:00',
  days: fromWeekdays(t.openHours?.days),
});

const durations: { value: OpenDuration; label: string }[] = [
  { value: '1h', label: '1 hour' },
  { value: '2h', label: '2 hours' },
  { value: 'all_day', label: 'All day' },
];

// Manage: the household's TVs. Each row says what the TV is doing now and offers the one thing to
// do about it; set-up (open hours, the key for the house) is behind Edit.
export function TvsPage() {
  const choose = useOpenEditor();
  const time = useFamilyTime();
  const queryClient = useQueryClient();
  const { tvs, skew } = useTvs();
  const history = $api.useQuery('get', '/tvs/history', {}, { refetchInterval: 60_000 });
  const refresh = () => refreshTvs(queryClient);
  // Each action keeps its key until the server answers: a tap retried after a lost answer (+1 hr
  // above all) is the same command, not a second one.
  const attempts = useAttempts();
  const keyed = (attempt: string) => ({ params: attempts.params(attempt), settled: { onSettled: attempts.settleIfAnswered(attempt) } });
  const end = useTurnOff();
  const extend = $api.useMutation('post', '/tvs/extend', { onSettled: refresh });
  const close = $api.useMutation('post', '/tvs/close', { onSettled: refresh });
  const open = $api.useMutation('post', '/tvs/open', { onSettled: refresh });
  const create = $api.useMutation('post', '/tvs', { onSuccess: refresh });
  const update = $api.useMutation('put', '/tvs/{tvId}', { onSuccess: refresh });
  const remove = $api.useMutation('delete', '/tvs/{tvId}', { onSettled: refresh });

  const [editing, setEditing] = useState<TvForm | null>(null);
  const [removing, setRemoving] = useState<TvState | null>(null);
  const [opening, setOpening] = useState(false);
  const [picked, setPicked] = useState<string[]>([]);
  const [duration, setDuration] = useState<OpenDuration>('1h');

  const list = tvs.data?.tvs ?? [];
  const kids = tvs.data?.children ?? [];
  const ends = list.map((t) => t.openUntil ?? t.session?.endsAt ?? null);
  const now = useTicking(ends.some(Boolean));
  const busy = end.isPending || extend.isPending || close.isPending;
  const rowError = end.error ?? extend.error ?? close.error;

  const startEdit = (form: TvForm) => {
    setEditing(form);
    create.reset();
    update.reset();
  };
  const save = (e: SyntheticEvent) => {
    e.preventDefault();
    if (!editing) return;
    const fields = {
      name: editing.name.trim(),
      room: editing.room.trim() || null,
      openHours: editing.hours ? openHours(editing.start, editing.end, editing.days) : null,
    };
    const done = { onSuccess: () => { setEditing(null); } };
    if (editing.id === undefined || editing.version === undefined) {
      const k = keyed(`create:${JSON.stringify(fields)}`);
      create.mutate({ params: k.params, body: fields }, { ...done, ...k.settled });
      return;
    }
    const id = editing.id;
    const k = keyed(`update:${id}:${String(editing.version)}:${JSON.stringify(fields)}`);
    update.mutate(
      { params: { ...k.params, path: { tvId: id } }, body: { ...fields, expectedVersion: editing.version } },
      {
        ...done,
        ...k.settled,
        onError: () => {
          // A stale version: show the TV as it is now, to check and save again.
          void tvs.refetch().then((r) => {
            const fresh = r.data?.tvs.find((t) => t.id === id);
            if (fresh) setEditing((now) => (now?.id === id ? formOf(fresh) : now));
          });
        },
      },
    );
  };

  const showOpen = () => {
    setPicked(list.map((t) => t.id));
    setDuration('1h');
    open.reset();
    setOpening(true);
  };
  const all = picked.length === list.length;
  const endingKids = list.filter((t) => picked.includes(t.id) && t.session?.watcher === 'child');

  const status = (tv: TvState) => {
    if (tv.prompt) return { meta: `${promptSource(tv.prompt)} · offline until you choose`, body: <WhoIsWatching tv={tv} kids={kids} /> };
    if (tv.session) {
      const s = tv.session;
      const left = s.endsAt ? secondsUntil(s.endsAt, skew, now) : null;
      return {
        meta: `${watcherLabel(s)} watching${s.watcher === 'child' ? ' · their TV time' : ''}`,
        trailing: (
          <>
            {left !== null && <Countdown seconds={left} />}
            <Button variant="danger" disabled={busy} aria-label={`Turn off ${tv.name}`} onClick={() => { end.turnOff(tv.id); }}>
              Turn off
            </Button>
          </>
        ),
      };
    }
    if (tv.open && tv.openClosesAt) {
      const byParent = tv.openReason === 'parent';
      return {
        meta: `Open until ${time(tv.openClosesAt)}${byParent ? '' : ' (open hours)'} · nobody is asked or charged`,
        trailing: byParent ? (
          <>
            <Button disabled={busy} aria-label={`Keep ${tv.name} open 1 hour longer`} onClick={() => { const k = keyed(`extend:${tv.id}`); extend.mutate({ params: k.params, body: { tvIds: [tv.id] } }, k.settled); }}>
              +1 hr
            </Button>
            <Button variant="danger" disabled={busy} aria-label={`Close ${tv.name} now`} onClick={() => { const k = keyed(`close:${tv.id}`); close.mutate({ params: k.params, body: { tvIds: [tv.id] } }, k.settled); }}>
              Close
            </Button>
          </>
        ) : undefined,
      };
    }
    return { meta: tv.power === 'on' ? 'On, offline' : 'Offline until someone is watching' };
  };

  const activity = (
    <>
      {kids.length > 0 && list.length > 0 && (
        <Section title="TV time" description="Earned with rewards, or given here.">
          {kids.map((k) => (
            <ChildTvTime key={k.childId} child={k} />
          ))}
        </Section>
      )}

      {(history.data?.sessions.length ?? 0) > 0 && (
        <Section title="Recently" description="The last sessions, newest first.">
          <List aria-label="Recent TV sessions">
            {history.data?.sessions.slice(0, 10).map((s) => (
              <ListRow
                key={s.id}
                muted={s.endedAt !== null}
                title={`${watcherLabel(s)} on ${s.tvName}`}
                meta={`${time(s.startedAt)}${s.endedAt ? `–${time(s.endedAt)}` : ''} · ${s.watcher === 'child' ? `${minutesLabel(s.watchedSeconds)} · ` : ''}${endReasonLabel(s.endReason)}`}
              />
            ))}
          </List>
        </Section>
      )}
    </>
  );
  return (
    <TwoColumns secondary={activity}>
      <PageHeader
        title="TVs"
        description="A TV goes online when someone is watching: a parent, or a child spending their TV time."
        actions={list.length > 0 && <Button variant="primary" onClick={choose(showOpen)}>Open TVs…</Button>}
      />
      {rowError && <Notice tone="error">{errorMessage(rowError)}</Notice>}

      <Section title="Now" count={list.length} actions={<Button onClick={choose(() => { startEdit(emptyTv); })}>Add a TV</Button>}>
        {list.length ? (
          <List aria-label="TVs">
            {list.map((tv) => {
              const s = status(tv);
              return (
                <ListRow
                  key={tv.id}
                  stackOnNarrow
                  title={tvTitle(tv)}
                  meta={s.meta}
                  action={{ label: `Edit ${tv.name}`, current: editing?.id === tv.id, onClick: choose(() => { startEdit(formOf(tv)); }) }}
                  trailing={s.trailing}
                >
                  {s.body}
                </ListRow>
              );
            })}
          </List>
        ) : (
          tvs.isSuccess && <EmptyState variant="surface" icon={Tv} title="No TVs yet" description="Add a TV, then give its key to your router, so that it stays offline until someone is watching." />
        )}
      </Section>

      <EditSheet
        draft={{ picked, duration }}
        open={opening}
        onClose={() => { setOpening(false); }}
        title="Open TVs"
        description="Simply online until then: nobody is asked who’s watching and nobody is charged."
        footer={
          <>
            <Button
              variant="primary"
              disabled={open.isPending || picked.length === 0}
              onClick={() => {
                const body = { ...(all ? { all: true } : { tvIds: picked }), duration };
                const k = keyed(`open:${JSON.stringify(body)}`);
                open.mutate({ params: k.params, body }, { onSuccess: () => { setOpening(false); }, ...k.settled });
              }}
            >
              {picked.length === 0 ? 'Choose a TV' : `Open ${all ? 'all TVs' : picked.length === 1 ? (list.find((t) => t.id === picked[0])?.name ?? '1 TV') : `${String(picked.length)} TVs`}`}
            </Button>
          </>
        }
      >
        <div className="grid gap-5">
          {open.error && <Notice tone="error">{errorMessage(open.error)}</Notice>}
          <CheckboxGroup legend="Which TVs">
            {list.map((t) => (
              <Checkbox
                key={t.id}
                label={tvTitle(t)}
                checked={picked.includes(t.id)}
                onChange={() => { setPicked((p) => (p.includes(t.id) ? p.filter((x) => x !== t.id) : [...p, t.id])); }}
              />
            ))}
          </CheckboxGroup>
          <SegmentedControl label="How long" options={durations} value={duration} onChange={setDuration} />
          {endingKids.map((t) => (
            <Notice key={t.id} tone="info">
              {t.session?.childName ?? 'A child'} is watching {t.name}: that stops now, and they keep the rest of their TV time.
            </Notice>
          ))}
        </div>
      </EditSheet>

      <EditSheet
        key={editing?.id ?? 'new'}
        draft={editing}
        open={editing !== null}
        onClose={() => { setEditing(null); }}
        title={editing?.id ? `Edit ${editing.name}` : 'Add a TV'}
        destructive={editing?.id && (
              <Button variant="danger" className="mr-auto" onClick={() => { setRemoving(list.find((t) => t.id === editing.id) ?? null); }}>
                Remove…
              </Button>
        )}
        footer={
          <>
            <Button variant="primary" type="submit" form="tv-form" disabled={create.isPending || update.isPending}>
              Save
            </Button>
          </>
        }
      >
        {editing && (
          <form id="tv-form" onSubmit={save} className="grid gap-5" aria-label={editing.id ? 'Edit TV' : 'Add a TV'}>
            <EditError error={create.error ?? update.error} />
            <div className="grid grid-cols-2 gap-4">
              <Input label="Name" value={editing.name} maxLength={80} required onChange={(e) => { setEditing({ ...editing, name: e.target.value }); }} />
              <Input label="Room" value={editing.room} maxLength={80} hint="Optional." onChange={(e) => { setEditing({ ...editing, room: e.target.value }); }} />
            </div>
            {editing.key && (
              <Input
                label="Key"
                hint="Your router and smart-home hub call the TV by this. Which devices belong to it stays with them."
                readOnly
                className="font-mono"
                value={editing.key}
                onFocus={(e) => { e.currentTarget.select(); }}
              />
            )}
            <Checkbox
              label="Open hours"
              hint="Every day in this window the TV is simply online, for anyone."
              checked={editing.hours}
              onChange={(e) => { setEditing({ ...editing, hours: e.target.checked }); }}
            />
            {editing.hours && (
              <>
                <div className="grid grid-cols-2 gap-4">
                  <Input label="From" type="time" value={editing.start} required onChange={(e) => { setEditing({ ...editing, start: e.target.value }); }} />
                  <Input label="Until" type="time" value={editing.end} required hint="Earlier than From runs past midnight." onChange={(e) => { setEditing({ ...editing, end: e.target.value }); }} />
                </div>
                <DayPicker label="Days it opens" value={editing.days} onChange={(days) => { setEditing({ ...editing, days }); }} />
                <p className="m-0 text-meta text-muted-foreground">{openHoursLabel(openHours(editing.start, editing.end, editing.days))}</p>
              </>
            )}
          </form>
        )}
      </EditSheet>

      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove ${removing.name}?` : ''}
        description="It isn’t let online any more. A session on it ends now; its history stays."
        confirmLabel={removing ? `Remove ${removing.name}` : 'Remove'}
        tone="danger"
        pending={remove.isPending}
        error={remove.error ? errorMessage(remove.error) : undefined}
        onCancel={() => { setRemoving(null); remove.reset(); }}
        onConfirm={() => {
          if (!removing) return;
          const k = keyed(`remove:${removing.id}`);
          remove.mutate({ params: { ...k.params, path: { tvId: removing.id } } }, { onSuccess: () => { setRemoving(null); setEditing(null); }, ...k.settled });
        }}
      />
    </TwoColumns>
  );
}

/** One child's TV time, where it came from, and giving or taking it back: as for the iPad on the Screen time page. */
function ChildTvTime({ child }: { child: TvChild }) {
  const time = useFamilyTime();
  const queryClient = useQueryClient();
  const refresh = () => refreshTvs(queryClient);
  const path = { childId: child.childId };
  const query = $api.useQuery('get', '/children/{childId}/tv', { params: { path } }, { refetchInterval: TV_REFRESH_MS });
  const grant = $api.useMutation('post', '/children/{childId}/screen-time/grant', { onSettled: refresh });
  const forfeit = $api.useMutation('post', '/children/{childId}/tv/credits/{creditId}/forfeit', { onSettled: refresh });
  const attempts = useAttempts();
  const choose = useOpenEditor();
  const [giving, setGiving] = useState(false);

  const give = (minutes: number) => {
    const attempt = `grant:${String(minutes)}`;
    grant.mutate(
      { params: { ...attempts.params(attempt), path }, body: { minutes, target: 'tv' } },
      { onSettled: attempts.settleIfAnswered(attempt), onSuccess: () => { setGiving(false); } },
    );
  };
  const takeBack = (creditId: string, done: () => void) => {
    const attempt = `forfeit:${creditId}`;
    forfeit.mutate({ params: { ...attempts.params(attempt), path: { ...path, creditId } }, body: {} }, { onSettled: attempts.settleIfAnswered(attempt), onSuccess: done });
  };

  return (
    <Panel
      heading={
        <span className="flex items-center gap-3">
          <ProfileAvatar name={child.name} color={child.color} size="small" aria-hidden="true" />
          {child.name}
          <Tag tone={child.tvSecondsRemaining > 0 ? 'info' : 'neutral'}>{minutesLabel(child.tvSecondsRemaining)}</Tag>
        </span>
      }
      aria-label={`${child.name}’s TV time`}
    >
      <div className="flex flex-col gap-5">
        {child.hours && !child.hours.open && child.hours.opensAt && <p className="m-0 text-muted-foreground">Screen time starts at {time(child.hours.opensAt)}</p>}
        {query.isError && <Notice tone="error">{errorMessage(query.error)}</Notice>}
        <div>
          <Button aria-label={`Give ${child.name} TV time`} onClick={choose(() => { grant.reset(); setGiving(true); })}>Give time…</Button>
        </div>
        <BankedTime
          name={child.name}
          credits={query.data ? creditsNow(query.data) : []}
          inUse="If they’re watching now, the TV goes offline once nothing is left."
          forfeit={forfeit}
          onTakeBack={takeBack}
        />
      </div>
      {giving && <GiveTime open={giving} tv name={child.name} pending={grant.isPending} error={grant.error} onClose={() => { setGiving(false); }} onGive={give} />}
    </Panel>
  );
}
