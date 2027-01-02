import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, LayoutDashboard, X } from 'lucide-react';
import { useState, type ReactNode, type SyntheticEvent } from 'react';

import { Button, ButtonPrimary, Checkbox, ConfirmDialog, EmptyState, Input, List, ListRow, Notice, PageHeader, Section, SegmentedControl, ListDetail } from '@app/design';

import { $api, errorMessage, idempotencyKey, meQuery, useAttempts, type Child, type Display } from '../api/client';
import { EditSheet, useOpenEditor, useDraft } from '../edits';
import type { components } from '../api/schema.gen';
import { useLocalHome } from '../local-home';
import { RouterButtonLink } from '../link';
import { EditError } from './edit-error';
import { cardKey, cardLabels, cardTitle, knownKinds, moved, withCard, type CardKind, type ViewCard } from './view-cards';

export type View = components['schemas']['View'];
type ViewBody = components['schemas']['NewView'];
const MOST_CARDS = 24;

/** The kinds of cards in these views that a display isn't allowed to show. */
export function missingCards(views: readonly View[], display: Display): CardKind[] {
  const kinds = new Set(views.flatMap((v) => v.cards.map((c) => c.kind)));
  return [...kinds].filter((k) => {
    const { scope } = cardLabels[k];
    return scope !== undefined && !display.scopes.includes(scope);
  });
}

// Manage: the household's views and the parent's own. Each is a page of a wall; Displays says which ones show where.
export function ViewsPage() {
  const choose = useOpenEditor();
  const local = useLocalHome();
  const queryClient = useQueryClient();
  const views = $api.useQuery('get', '/views');
  const displays = $api.useQuery('get', '/displays');
  const children = $api.useQuery('get', '/children');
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
  const shownOn = (v: View) => displays.data?.filter((d) => d.viewIds.includes(v.id)).map((d) => d.name) ?? [];
  const show = (what: typeof open) => { add.reset(); edit.reset(); setOpen(what); };
  const close = () => { setOpen(null); };
  const save = ({ mine = false, ...body }: ViewBody) => {
    const attempt = JSON.stringify([editing?.id, editing?.version, mine, body]);
    const done = { onSettled: attempts.settleIfAnswered(attempt), onSuccess: close };
    if (editing) edit.mutate({ params: { ...attempts.params(attempt), path: { viewId: editing.id } }, body: { ...body, expectedVersion: editing.version } }, done);
    else add.mutate({ params: attempts.params(attempt), body: { ...body, mine } }, done);
  };

  return (
    <ListDetail prompt="Choose a view to edit">
      <PageHeader
        title="Views"
        description="Each view is a page of a wall display: which cards it has, and in what order. Choose the pages of each display under Displays."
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
                meta={[...(v.mine ? ['only for you'] : []), v.cards.map((c) => cardTitle(c, children.data?.items, local?.catalog)).join(', '), shownOn(v).length ? `on ${shownOn(v).join(', ')}` : 'not on a display'].join(' · ')}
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
          <ViewForm key={editing ? `${editing.id}:${String(editing.version)}` : 'new'} view={editing} kids={children.data?.items ?? []} onSave={save}>
            <EditError error={editing ? edit.error : add.error} />
          </ViewForm>
        )}
      </EditSheet>
      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove ${removing.name}?` : ''}
        description={removing && shownOn(removing).length ? `It goes from ${shownOn(removing).join(', ')}. A display without any other view shows the standard wall.` : 'No display shows it.'}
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
function ViewForm({ view, kids, children, onSave }: { view: View | undefined; kids: readonly Child[]; children: ReactNode; onSave: (body: ViewBody) => void }) {
  const [name, setName] = useState(view?.name ?? '');
  const [cards, setCards] = useState<ViewCard[]>(view?.cards ?? [{ kind: 'today', size: 'full' }]);
  const local = useLocalHome();
  const [mine, setMine] = useState(view?.mine ?? false);
  const me = useQuery(meQuery).data?.adult.id;
  useDraft({ name, cards, mine });
  const personal = cards.some(c => !cardLabels[c.kind].scope);
  const some: ViewCard[] = [
    ...knownKinds.map((kind): ViewCard => ({ kind, size: 'full' })),
    ...kids.map(({ id }): ViewCard => ({ kind: 'today', childId: id, size: 'full' })),
    ...(mine ? local?.personalKinds(me) ?? [] : []).map((kind): ViewCard => ({ kind, size: 'full' })),
    ...(local?.choices ?? []).map((houseCardId): ViewCard => ({ kind: 'house', houseCardId, size: 'half' })),
  ];
  const left = cards.length < MOST_CARDS ? some.filter((s) => !cards.some((c) => cardKey(c) === cardKey(s))) : [];
  const move = (i: number, by: -1 | 1) => { setCards((old) => moved(old, i, by)); };
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    onSave({ name: name.trim(), cards, mine });
  };
  return (
    <form id="view" onSubmit={submit} className="grid gap-5" aria-label={view ? 'Edit view' : 'Add a view'}>
      {children}
      <Input label="Name" value={name} onChange={(e) => { setName(e.target.value); }} placeholder="Kitchen" maxLength={80} required />
      {!view && <Checkbox label="Only for me" disabled={personal} hint={personal ? 'Remove your personal cards to share this view.' : 'Other parents don’t see it, and it can only be on a display that is only for you.'} checked={mine} onChange={(e) => { setMine(e.target.checked); }} />}
      <List aria-label="Cards, from top to bottom">
        {cards.map((card, i) => {
          const key = cardKey(card);
          const title = cardTitle(card, kids, local?.catalog);
          return (
            <ListRow
              key={key}
              title={title}
              meta={card.childId ? 'One child’s chores and routines.' : cardLabels[card.kind].detail}
              trailing={
                <Button variant="quiet" aria-label={`Leave out ${title}`} disabled={cards.length === 1} onClick={() => { setCards((old) => old.filter((c) => cardKey(c) !== key)); }}>
                  <X aria-hidden="true" size={20} />
                </Button>
              }
            >
              <div className="mt-2 flex flex-wrap items-center gap-1">
                {(card.kind !== 'today' || card.childId) && (
                  <SegmentedControl
                    label={`Width of ${title}`}
                    value={card.size}
                    onChange={(s) => { setCards((old) => old.map((c) => (cardKey(c) === key ? { ...c, size: s } : c))); }}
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
          {left.map((card) => (
            <Button className="max-w-full whitespace-normal" key={cardKey(card)} onClick={() => { setCards((old) => withCard(old, card)); }}>{`Add ${cardTitle(card, kids, local?.catalog)}`}</Button>
          ))}
        </div>
      )}
    </form>
  );
}
