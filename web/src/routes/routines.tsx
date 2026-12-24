import { useQueryClient } from '@tanstack/react-query';
import { ArrowUp, ListChecks, Users, X } from 'lucide-react';
import { useState, type ReactNode, type SyntheticEvent } from 'react';

import { Button, ButtonPrimary, ConfirmDialog, DayPicker, EmptyState, Input, List, ListRow, Notice, PageHeader, pointsLabel, ProfileAvatar, Section, Sheet } from '@app/design';

import { $api, errorMessage, useAttempts, type Child } from '../api/client';
import type { components } from '../api/schema.gen';
import { RouterButtonLink } from '../link';
import { schedule, WhoseControl } from './chores';
import { EditError } from './edit-error';

type Routine = components['schemas']['Routine'];
type RoutineBody = { childId: string; title: string; points: number; days: number[]; steps: { id?: string; title: string }[] };

const MAX_STEPS = 20;

// Manage: each child's routines: steps ticked one by one, approved and paid as one.
export function RoutinesPage() {
  const queryClient = useQueryClient();
  const children = $api.useQuery('get', '/children');
  const routines = $api.useQuery('get', '/routines');
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['get', '/routines'] });
  const create = $api.useMutation('post', '/routines', { onSuccess: refresh });
  // A stale save refetches, and the form starts again from the newer version.
  const edit = $api.useMutation('put', '/routines/{routineId}', { onSuccess: refresh, onError: refresh });
  const archive = $api.useMutation('delete', '/routines/{routineId}', { onSuccess: refresh });
  const attempts = useAttempts();
  const [open, setOpen] = useState<'new' | { id: string } | null>(null);
  const [removing, setRemoving] = useState<Routine | null>(null);

  const all = children.data?.items ?? [];
  const live = all.filter((c) => !c.archived);
  const list = routines.data ?? [];
  const owners = [...live, ...all.filter((c) => c.archived && list.some((r) => r.childId === c.id))];
  const editing = open && open !== 'new' ? list.find((r) => r.id === open.id) : undefined;

  const show = (what: typeof open) => { create.reset(); edit.reset(); setOpen(what); };
  const close = () => { show(null); };
  const save = (body: RoutineBody) => {
    // The key covers the whole request, version included (see ChoresPage).
    const attempt = `routine:${editing ? `${editing.id}:${String(editing.version)}` : 'new'}:${JSON.stringify(body)}`;
    const params = attempts.params(attempt);
    const done = { onSettled: attempts.settleIfAnswered(attempt), onSuccess: close };
    if (editing) edit.mutate({ params: { ...params, path: { routineId: editing.id } }, body: { ...body, expectedVersion: editing.version } }, done);
    else create.mutate({ params, body: { ...body, steps: body.steps.map((s) => s.title) } }, done);
  };
  const add = <ButtonPrimary onClick={() => { show('new'); }}>Add routine</ButtonPrimary>;

  return (
    <>
      <PageHeader title="Routines" description="Steps a child ticks one by one, such as getting ready for school. You approve the whole routine once." actions={live.length > 0 && add} />
      {(routines.isError || children.isError) && <Notice tone="error">{errorMessage(routines.error ?? children.error)}</Notice>}
      {children.isSuccess && live.length === 0 ? (
        <EmptyState
          variant="surface"
          icon={Users}
          title="No children yet"
          description="Add a child first, then give them a routine."
          action={<RouterButtonLink to="/children" variant="primary">Add a child</RouterButtonLink>}
        />
      ) : routines.isSuccess && list.length === 0 ? (
        <EmptyState variant="surface" icon={ListChecks} title="No routines yet" description="A morning or bedtime list is a good first one." action={add} />
      ) : (
        owners.map((kid) => {
          const mine = list.filter((r) => r.childId === kid.id);
          if (!mine.length) return null;
          return (
            <Section key={kid.id} title={kid.archived ? `${kid.name} (archived)` : kid.name} count={mine.length}>
              <List aria-label={`${kid.name}’s routines`}>
                {mine.map((r) => (
                  <ListRow
                    key={r.id}
                    stackOnNarrow
                    leading={<ProfileAvatar name={kid.name} color={kid.color} size="small" aria-hidden="true" />}
                    title={r.title}
                    meta={
                      <>
                        {`${pointsLabel(r.points)} · ${schedule(r.days)}`}
                        <br />
                        {r.steps.map((s) => s.title).join(', ')}
                      </>
                    }
                    trailing={
                      <>
                        <Button variant="quiet" aria-label={`Edit ${r.title} (${kid.name})`} onClick={() => { show({ id: r.id }); }}>
                          Edit
                        </Button>
                        <Button variant="quiet" aria-label={`Remove ${r.title} (${kid.name})`} onClick={() => { setRemoving(r); }}>
                          Remove…
                        </Button>
                      </>
                    }
                  />
                ))}
              </List>
            </Section>
          );
        })
      )}
      <Sheet
        open={open === 'new' || editing !== undefined}
        onClose={close}
        title={editing ? `Edit ${editing.title}` : 'Add a routine'}
        description={editing ? 'Changes apply from today. Points already earned stay.' : 'It shows on the child’s list on the days you choose.'}
        footer={
          <>
            <Button onClick={close}>Cancel</Button>
            <ButtonPrimary type="submit" form="routine" disabled={create.isPending || edit.isPending}>{editing ? 'Save' : 'Add routine'}</ButtonPrimary>
          </>
        }
      >
        {(editing ?? open === 'new') && (
          <RoutineForm key={editing ? `${editing.id}:${String(editing.version)}` : 'new'} routine={editing} kids={live} onSave={save}>
            <EditError error={edit.error ?? create.error} />
          </RoutineForm>
        )}
      </Sheet>
      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove ${removing.title}?` : ''}
        description="It leaves the wall display from today. Points already earned stay."
        confirmLabel="Remove"
        tone="danger"
        pending={archive.isPending}
        error={archive.error ? errorMessage(archive.error) : undefined}
        onCancel={() => { setRemoving(null); archive.reset(); }}
        onConfirm={() => {
          if (!removing) return;
          const attempt = `remove:${removing.id}`;
          archive.mutate(
            { params: { ...attempts.params(attempt), path: { routineId: removing.id } } },
            { onSettled: attempts.settleIfAnswered(attempt), onSuccess: () => { setRemoving(null); } },
          );
        }}
      />
    </>
  );
}

/** A step being edited. `key` is for React only; `id` is the server's, kept so a tick today stays. */
type StepDraft = { key: number; id?: string; title: string };

/** Add or edit: started from one version of the routine (keyed by it, so a newer one starts again). */
function RoutineForm({ routine, kids, children, onSave }: { routine: Routine | undefined; kids: Child[]; children: ReactNode; onSave: (body: RoutineBody) => void }) {
  const [childId, setChildId] = useState(routine?.childId ?? kids[0]?.id ?? '');
  const [title, setTitle] = useState(routine?.title ?? '');
  const [points, setPoints] = useState(String(routine?.points ?? 3));
  const [days, setDays] = useState<number[]>(routine?.days ?? []);
  const [steps, setSteps] = useState<StepDraft[]>(() => (routine?.steps ?? [{ title: '' }, { title: '' }]).map((s, key) => ({ ...s, key })));
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const kept = steps.map(({ id, title: t }) => ({ ...(id ? { id } : {}), title: t.trim() })).filter((s) => s.title);
    onSave({ childId, title, points: Number(points), days, steps: kept });
  };
  const moveUp = (i: number) => {
    setSteps((old) => old.map((s, j) => (j === i - 1 ? (old[i] ?? s) : j === i ? (old[i - 1] ?? s) : s)));
  };
  return (
    <form id="routine" onSubmit={submit} className="grid gap-5" aria-label={routine ? 'Edit routine' : 'Add a routine'}>
      {children}
      <WhoseControl label="For" value={childId} kids={kids} onChange={setChildId} />
      <Input label="Routine" value={title} onChange={(e) => { setTitle(e.target.value); }} placeholder="Morning" maxLength={80} required />
      <Input label="Points" hint="For the whole routine." type="number" inputMode="numeric" min={0} max={1000} value={points} onChange={(e) => { setPoints(e.target.value); }} required />
      <DayPicker label="Days" value={days} onChange={setDays} />
      <div className="grid gap-3" role="group" aria-label="Steps">
        {steps.map((s, i) => (
          <div key={s.key} className="flex items-end gap-2">
            <div className="min-w-0 flex-1">
              <Input
                label={`Step ${String(i + 1)}`}
                value={s.title}
                maxLength={80}
                required={i === 0}
                onChange={(e) => { setSteps((old) => old.map((o) => (o.key === s.key ? { ...o, title: e.target.value } : o))); }}
              />
            </div>
            <Button variant="quiet" aria-label={`Move step ${String(i + 1)} up`} disabled={i === 0} onClick={() => { moveUp(i); }}>
              <ArrowUp aria-hidden="true" size={20} />
            </Button>
            <Button variant="quiet" aria-label={`Remove step ${String(i + 1)}`} disabled={steps.length === 1} onClick={() => { setSteps((old) => old.filter((o) => o.key !== s.key)); }}>
              <X aria-hidden="true" size={20} />
            </Button>
          </div>
        ))}
        {steps.length < MAX_STEPS && (
          <div>
            <Button onClick={() => { setSteps((old) => [...old, { key: Math.max(...old.map((o) => o.key)) + 1, title: '' }]); }}>Add a step</Button>
          </div>
        )}
      </div>
    </form>
  );
}
