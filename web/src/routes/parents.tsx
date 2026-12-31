import { useQueryClient } from '@tanstack/react-query';
import { useState, type SyntheticEvent } from 'react';

import { Button, ButtonPrimary, Checkbox, ConfirmDialog, Input, List, ListRow, Notice, PageHeader, Section, ListDetail } from '@app/design';

import { $api, errorMessage, useAttempts, type Adult } from '../api/client';
import { EditSheet, useOpenEditor, useDraft } from '../edits';
import { useReauth } from './reauth';

// Manage: the parents, and the address each signs in with. Nobody changes their own address or removes
// themselves, so there is always one who gets in.
export function ParentsPage() {
  const choose = useOpenEditor();
  const queryClient = useQueryClient();
  const parents = $api.useQuery('get', '/adults');
  const refresh = () => queryClient.invalidateQueries();
  const add = $api.useMutation('post', '/adults', { onSuccess: refresh });
  const update = $api.useMutation('put', '/adults/{adultId}', { onSuccess: refresh });
  const remove = $api.useMutation('delete', '/adults/{adultId}', { onSuccess: refresh });
  const attempts = useAttempts();
  const reauth = useReauth();

  const [editing, setEditing] = useState<Adult | 'new' | null>(null);
  const [removing, setRemoving] = useState<Adult | null>(null);
  const [withMade, setWithMade] = useState(true);

  // What the one who is being removed has paired, made or added. Their assistants and own displays go with them anyway.
  const asks = { enabled: removing !== null };
  const walls = $api.useQuery('get', '/displays', {}, asks);
  const devices = $api.useQuery('get', '/devices', {}, asks);
  const keys = $api.useQuery('get', '/credentials', {}, asks);
  const calendars = $api.useQuery('get', '/calendars', {}, asks);
  const theirs = <T extends { madeBy?: { id: string } }>(list: T[] = []) => list.filter((one) => one.madeBy?.id === removing?.id);
  const theirKeys = theirs(keys.data?.items).filter((c) => c.kind === 'service');
  const theirDevices = theirs(devices.data?.devices);
  const made = [
    ...theirs(walls.data).filter((d) => !d.owner).map((d) => `${d.name} (wall display)`),
    ...theirDevices.map((d) => `${d.name} (child’s device)`),
    ...theirKeys.map((c) => `${c.name} (house key)`),
    ...theirs(calendars.data?.calendars).map((c) => `${c.name} (calendar link)`),
  ];
  const notListed = walls.isError || devices.isError || keys.isError || calendars.isError;
  const consequences = [
    ...(theirDevices.some((d) => d.platform === 'ios') || devices.isError ? ['iPads removed this way lock the next time they connect, and have to be paired again.'] : []),
    ...(theirKeys.length > 0 || keys.isError ? ['Whatever uses a removed house key at home stops working.'] : []),
  ];

  const open = (who: Adult | 'new') => { reauth.first(() => { add.reset(); update.reset(); setEditing(who); }); };
  const close = () => { setEditing(null); };
  const save = (body: { name: string; email: string }) => {
    const id = editing === 'new' || editing === null ? null : editing.id;
    const attempt = `parent:${id ?? 'new'}:${JSON.stringify(body)}`;
    const then = { onSettled: attempts.settleIfAnswered(attempt), onSuccess: close, onError: reauth.ask };
    const params = attempts.params(attempt);
    if (id === null) add.mutate({ params, body }, then);
    else update.mutate({ params: { ...params, path: { adultId: id } }, body }, then);
  };
  const confirmRemove = (who: Adult) => {
    const attempt = `parent:remove:${who.id}:${String(withMade)}`;
    remove.mutate(
      { params: { ...attempts.params(attempt), path: { adultId: who.id }, query: { withMade } } },
      { onSettled: attempts.settleIfAnswered(attempt), onSuccess: () => { setRemoving(null); close(); }, onError: reauth.ask },
    );
  };
  const failed = editing === 'new' ? add.error : update.error;

  return (
    <ListDetail prompt="Choose a parent to manage">
      <PageHeader
        title="Parents"
        description="Each parent signs in with their own Google account, and can do everything here."
        actions={<ButtonPrimary onClick={choose(() => { open('new'); })}>Add a parent</ButtonPrimary>}
      />
      {parents.isError && <Notice tone="error">{errorMessage(parents.error)}</Notice>}
      {parents.data && (
        <Section title="Parents" count={parents.data.items.length} hideTitle>
          <List aria-label="Parents">
            {parents.data.items.map((p) => (
              <ListRow
                key={p.id}
                title={p.you ? `${p.name} (you)` : p.name}
                meta={p.email}
                action={{ label: `Change ${p.name}`, current: editing && editing !== 'new' ? editing.id === p.id : false, onClick: choose(() => { open(p); }) }}
              />
            ))}
          </List>
        </Section>
      )}

      <EditSheet
        open={editing !== null}
        key={editing && editing !== 'new' ? editing.id : 'new'}
        destructive={editing && editing !== 'new' && !editing.you && (
          <Button variant="danger" onClick={() => { reauth.first(() => { remove.reset(); setWithMade(true); setRemoving(editing); }); }}>Remove…</Button>
        )}
        onClose={close}
        title={editing === 'new' || editing === null ? 'Add a parent' : `Change ${editing.name}`}
        description={editing === 'new' ? 'Whoever runs this app also has to allow their address at the sign-in.' : undefined}
        footer={<ButtonPrimary type="submit" form="parent" disabled={add.isPending || update.isPending}>{editing === 'new' ? 'Add parent' : 'Save'}</ButtonPrimary>}
      >
        {editing !== null && (
          <ParentForm key={editing === 'new' ? 'new' : editing.id} parent={editing === 'new' ? null : editing} error={failed && !reauth.needsSignIn(failed) ? errorMessage(failed) : null} onSave={save} />
        )}
      </EditSheet>

      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove ${removing.name}?` : ''}
        description="They are signed out everywhere at once, on phones too, and their Google calendars are disconnected. Displays and views that are only theirs go too. What they did stays in the history."
        confirmLabel="Remove"
        tone="danger"
        pending={remove.isPending || walls.isLoading || devices.isLoading || keys.isLoading || calendars.isLoading}
        error={remove.error && !reauth.needsSignIn(remove.error) ? errorMessage(remove.error) : undefined}
        onCancel={() => { setRemoving(null); }}
        onConfirm={() => { if (removing) confirmRemove(removing); }}
      >
        {(made.length > 0 || notListed) && (
          <div className="grid gap-3">
            {made.length > 0 && <List aria-label="What they paired, made or added">{made.map((one, n) => <ListRow key={n} title={one} />)}</List>}
            {notListed && <Notice tone="attention">Not everything they paired, made or added could be listed.</Notice>}
            <Checkbox
              label="Remove what they paired, made or added, too"
              hint={consequences.length > 0 ? consequences.join(' ') : undefined}
              checked={withMade}
              onChange={(e) => { setWithMade(e.target.checked); }}
            />
          </div>
        )}
      </ConfirmDialog>
      {reauth.dialog}
    </ListDetail>
  );
}

function ParentForm({ parent, error, onSave }: { parent: Adult | null; error: string | null; onSave: (body: { name: string; email: string }) => void }) {
  const [name, setName] = useState(parent?.name ?? '');
  const [email, setEmail] = useState(parent?.email ?? '');
  useDraft({ name, email });
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    onSave({ name, email });
  };
  let hint = 'The one they sign in to Google with.';
  if (parent?.you) hint = 'Only another parent can change it. Alone here? Add yourself with the new address, sign in with it, then remove this one.';
  else if (parent) hint = 'A new address signs them out everywhere. From then on only the new one gets in.';
  return (
    <form id="parent" onSubmit={submit} className="grid gap-5" aria-label={parent ? `Change ${parent.name}` : 'Add a parent'}>
      {error && <Notice tone="error">{error}</Notice>}
      <Input label="Name" value={name} onChange={(e) => { setName(e.target.value); }} maxLength={40} required />
      <Input label="Google address" type="email" value={email} onChange={(e) => { setEmail(e.target.value); }} maxLength={254} hint={hint} disabled={parent?.you ?? false} required />
    </form>
  );
}
