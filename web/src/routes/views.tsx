import { useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, LayoutDashboard, X } from 'lucide-react';
import { useState, type ReactNode, type SyntheticEvent } from 'react';

import { Button, ButtonPrimary, ConfirmDialog, EmptyState, Input, List, ListRow, Notice, PageHeader, Section, SegmentedControl, ListDetail } from '@app/design';

import { $api, errorMessage, idempotencyKey, useAttempts, type Display } from '../api/client';
import { EditSheet, useOpenEditor, useDraft } from '../edits';
import type { components } from '../api/schema.gen';
import { RouterButtonLink } from '../link';
import { EditError } from './edit-error';
import { cardKinds, cardLabels, type CardKind, type ViewCard } from './wall-view';

export type View = components['schemas']['View'];
type ViewBody = components['schemas']['NewView'];


/** The cards of a view that a display isn't allowed to show. */
export function missingCards(view: View | undefined, display: Display): CardKind[] {
  return view?.cards.map((c) => c.kind).filter((k) => !display.scopes.includes(cardLabels[k].scope)) ?? [];
}

// Manage: the household's views. Each is a list of the wall's cards; Displays says which one shows where.
export function ViewsPage() {
  const choose = useOpenEditor();
  const queryClient = useQueryClient();
  const views = $api.useQuery('get', '/views');
  const displays = $api.useQuery('get', '/displays');
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: ['get', '/views'] }),
    queryClient.invalidateQueries({ queryKey: ['get', '/displays'] }),
  ]);
  const add = $api.useMutation('post', '/views', { onSuccess: refresh });
  // A stale save refetches, and the form starts again from the newer version.
  const edit = $api.useMutation('put', '/views/{viewId}', { onSuccess: refresh, onError: refresh });
  const remove = $api.useMutation('delete', '/views/{viewId}', { onSuccess: refresh });
  const attempts = useAttempts();
  const [open, setOpen] = useState<'new' | { id: string } | null>(null);
  const [removing, setRemoving] = useState<View | null>(null);

  const list = views.data?.views ?? [];
  const editing = open && open !== 'new' ? list.find((v) => v.id === open.id) : undefined;
  const shownOn = (v: View) => displays.data?.filter((d) => d.viewId === v.id).map((d) => d.name) ?? [];
  const show = (what: typeof open) => { add.reset(); edit.reset(); setOpen(what); };
  const close = () => { setOpen(null); };
  const save = (body: ViewBody) => {
    const attempt = JSON.stringify([editing?.id, editing?.version, body]);
    const done = { onSettled: attempts.settleIfAnswered(attempt), onSuccess: close };
    if (editing) edit.mutate({ params: { ...attempts.params(attempt), path: { viewId: editing.id } }, body: { ...body, expectedVersion: editing.version } }, done);
    else add.mutate({ params: attempts.params(attempt), body }, done);
  };

  return (
    <ListDetail prompt="Choose a view to edit">
      <PageHeader
        title="Views"
        description="Which cards a wall display shows, and in what order. Choose the view for each display under Displays."
        actions={
          <>
            <ButtonPrimary onClick={choose(() => { show('new'); })}>Add a view</ButtonPrimary>
            <RouterButtonLink to="/displays" variant="quiet">Displays</RouterButtonLink>
          </>
        }
      />
      {views.isError && <Notice tone="error">{errorMessage(views.error)}</Notice>}
      {list.length ? (
        <Section title="Your views" count={list.length}>
          <List aria-label="Views">
            {list.map((v) => (
              <ListRow
                key={v.id}
                leading={<LayoutDashboard aria-hidden="true" size={22} />}
                title={v.name}
                meta={[v.cards.map((c) => cardLabels[c.kind].title).join(', '), shownOn(v).length ? `on ${shownOn(v).join(', ')}` : 'not on a display'].join(' · ')}
                action={{ label: `Edit ${v.name}`, current: editing?.id === v.id, onClick: choose(() => { show({ id: v.id }); }) }}
              />
            ))}
          </List>
        </Section>
      ) : (
        views.isSuccess && (
          <EmptyState variant="surface" icon={LayoutDashboard} title="No views yet" description="Every display shows the standard wall: the children’s day, then everything else it may show." action={<ButtonPrimary onClick={choose(() => { show('new'); })}>Add a view</ButtonPrimary>} />
        )
      )}
      <EditSheet
        open={open === 'new' || editing !== undefined}
        key={editing?.id ?? 'new'}
        destructive={editing && <Button variant="danger" onClick={() => { setRemoving(editing); }}>Remove…</Button>}
        onClose={close}
        title={editing ? `Edit ${editing.name}` : 'Add a view'}
        description="From top to bottom. Two halves in a row sit side by side."
        footer={<ButtonPrimary type="submit" form="view" disabled={add.isPending || edit.isPending}>{editing ? 'Save' : 'Add view'}</ButtonPrimary>}
      >
        {(open === 'new' || editing) && (
          <ViewForm key={editing ? `${editing.id}:${String(editing.version)}` : 'new'} view={editing} onSave={save}>
            <EditError error={editing ? edit.error : add.error} />
          </ViewForm>
        )}
      </EditSheet>
      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove ${removing.name}?` : ''}
        description={removing && shownOn(removing).length ? `${shownOn(removing).join(', ')} will show the standard wall again.` : 'No display shows it.'}
        confirmLabel="Remove"
        tone="danger"
        pending={remove.isPending}
        error={remove.error ? errorMessage(remove.error) : undefined}
        onCancel={() => { setRemoving(null); remove.reset(); }}
        onConfirm={() => {
          if (!removing) return;
          remove.mutate({ params: { ...idempotencyKey(), path: { viewId: removing.id } } }, { onSuccess: () => { setRemoving(null); close(); } });
        }}
      />
    </ListDetail>
  );
}

/** Add or edit: started from one version of the view (keyed by it, so a newer one starts again). */
function ViewForm({ view, children, onSave }: { view: View | undefined; children: ReactNode; onSave: (body: ViewBody) => void }) {
  const [name, setName] = useState(view?.name ?? '');
  const [cards, setCards] = useState<ViewCard[]>(view?.cards ?? [{ kind: 'today', size: 'full' }]);
  useDraft({ name, cards });
  const left = cardKinds.filter((k) => !cards.some((c) => c.kind === k));
  const move = (i: number, by: -1 | 1) => {
    setCards((old) => {
      const next = old.filter((_, j) => j !== i);
      next.splice(i + by, 0, ...old.slice(i, i + 1));
      return next;
    });
  };
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    onSave({ name: name.trim(), cards });
  };
  return (
    <form id="view" onSubmit={submit} className="grid gap-5" aria-label={view ? 'Edit view' : 'Add a view'}>
      {children}
      <Input label="Name" value={name} onChange={(e) => { setName(e.target.value); }} placeholder="Kitchen" maxLength={80} required />
      <List aria-label="Cards, from top to bottom">
        {cards.map(({ kind, size }, i) => {
          const { title, detail } = cardLabels[kind];
          return (
            <ListRow
              key={kind}
              title={title}
              meta={detail}
              trailing={
                <Button variant="quiet" aria-label={`Leave out ${title}`} disabled={cards.length === 1} onClick={() => { setCards((old) => old.filter((c) => c.kind !== kind)); }}>
                  <X aria-hidden="true" size={20} />
                </Button>
              }
            >
              <div className="mt-2 flex items-center gap-1">
                {kind !== 'today' && (
                  <SegmentedControl
                    label={`Width of ${title}`}
                    value={size}
                    onChange={(s) => { setCards((old) => old.map((c) => (c.kind === kind ? { ...c, size: s } : c))); }}
                    options={[
                      { value: 'full', label: 'Full' },
                      { value: 'half', label: 'Half' },
                    ]}
                  />
                )}
                <Button variant="quiet" aria-label={`Move ${title} up`} disabled={i === 0} onClick={() => { move(i, -1); }}>
                  <ArrowUp aria-hidden="true" size={20} />
                </Button>
                <Button variant="quiet" aria-label={`Move ${title} down`} disabled={i === cards.length - 1} onClick={() => { move(i, 1); }}>
                  <ArrowDown aria-hidden="true" size={20} />
                </Button>
              </div>
            </ListRow>
          );
        })}
      </List>
      {left.length > 0 && (
        <div className="flex flex-wrap gap-2" role="group" aria-label="Add a card">
          {left.map((kind) => (
            <Button key={kind} onClick={() => { setCards((old) => [...old, { kind, size: 'full' }]); }}>{`Add ${cardLabels[kind].title}`}</Button>
          ))}
        </div>
      )}
    </form>
  );
}
