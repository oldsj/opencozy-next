import { useQueryClient } from '@tanstack/react-query';
import { Thermometer } from 'lucide-react';
import { useState, type ReactNode, type SyntheticEvent } from 'react';

import { Button, ButtonPrimary, ConfirmDialog, EmptyState, Field, Input, List, ListRow, Notice, PageHeader, Section, Tag, ListDetail } from '@app/design';

import { APP_NAME } from '../app-name';
import { $api, errorMessage, idempotencyKey, useAttempts } from '../api/client';
import { EditSheet, useOpenEditor, useDraft } from '../edits';
import type { components } from '../api/schema.gen';
import { RouterButtonLink } from '../link';
import { readingOf, type HomeTile } from './display-home';
import { EditError } from './edit-error';
import { clockSkew, useTicking } from './tv';

type TileBody = components['schemas']['NewHomeTile'];

const kindLabels: Record<HomeTile['kind'], string> = {
  fahrenheit: 'Temperature (°F)',
  celsius: 'Temperature (°C)',
  humidity: 'Humidity',
  door: 'Door or window, open or closed',
  appliance: 'Appliance, running or off',
};
export const HOUSE_KEY = { pattern: '[a-z0-9][a-z0-9_.\\-]*', title: 'Small letters, digits, dots, dashes and underscores', maxLength: 64, autoCapitalize: 'none', autoComplete: 'off', spellCheck: false } as const;

// Manage: which values the house may send. It can't add one itself, and a tile never switches anything.
export function HomeTilesPage() {
  const choose = useOpenEditor();
  const queryClient = useQueryClient();
  const tiles = $api.useQuery('get', '/home/tiles', {}, { refetchInterval: 60_000 });
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['get', '/home/tiles'] });
  const add = $api.useMutation('post', '/home/tiles', { onSuccess: refresh });
  // A stale save refetches, and the form starts again from the newer version.
  const edit = $api.useMutation('put', '/home/tiles/{tileId}', { onSuccess: refresh, onError: refresh });
  const remove = $api.useMutation('delete', '/home/tiles/{tileId}', { onSuccess: refresh });
  const attempts = useAttempts();
  const [open, setOpen] = useState<'new' | { id: string } | null>(null);
  const [removing, setRemoving] = useState<HomeTile | null>(null);
  const now = useTicking(true) + clockSkew(tiles.data?.serverTime, tiles.dataUpdatedAt);

  const list = tiles.data?.tiles ?? [];
  const editing = open && open !== 'new' ? list.find((t) => t.id === open.id) : undefined;
  const show = (what: typeof open) => { add.reset(); edit.reset(); setOpen(what); };
  const close = () => { setOpen(null); };
  const save = (body: TileBody) => {
    const attempt = JSON.stringify([editing?.id, editing?.version, body]);
    const done = { onSettled: attempts.settleIfAnswered(attempt), onSuccess: close };
    if (editing) edit.mutate({ params: { ...attempts.params(attempt), path: { tileId: editing.id } }, body: { ...body, expectedVersion: editing.version } }, done);
    else add.mutate({ params: attempts.params(attempt), body }, done);
  };

  return (
    <ListDetail prompt="Choose a tile to edit">
      <PageHeader
        title="Home tiles"
        description="Values from your home on the wall display, such as a temperature or whether a door is open. They only show; nothing here switches anything."
        actions={<ButtonPrimary onClick={choose(() => { show('new'); })}>Allow a tile</ButtonPrimary>}
      />
      {tiles.isError && <Notice tone="error">{errorMessage(tiles.error)}</Notice>}
      {list.length ? (
        <Section title="Allowed" count={list.length} description="Your smart-home system can send these and nothing else.">
          <List aria-label="Home tiles">
            {list.map((t) => {
              const { icon: Icon, value, unit, status, note } = readingOf(t, now);
              return (
                <ListRow
                  key={t.id}
                  leading={<Icon aria-hidden="true" size={22} />}
                  title={t.label}
                  meta={[t.value === undefined ? null : `${value}${unit ?? ''}`, note, kindLabels[t.kind], t.key].filter(Boolean).join(' · ')}
                  action={{ label: `Edit ${t.label}`, current: editing?.id === t.id, onClick: choose(() => { show({ id: t.id }); }) }}
                  trailing={status === 'stale' && t.value !== undefined && <Tag tone="attention">Old</Tag>}
                />
              );
            })}
          </List>
        </Section>
      ) : (
        tiles.isSuccess && (
          <EmptyState
            variant="surface"
            icon={Thermometer}
            title="No home tiles yet"
            description="Allow a value here, then let your smart-home system send it, with a key of its own from Connections."
            action={<RouterButtonLink to="/connections">Connections</RouterButtonLink>}
          />
        )
      )}
      <EditSheet
        open={open === 'new' || editing !== undefined}
        key={editing?.id ?? 'new'}
        destructive={editing && <Button variant="danger" onClick={() => { setRemoving(editing); }}>Remove…</Button>}
        onClose={close}
        title={editing ? `Edit ${editing.label}` : 'Allow a tile'}
        description="Everyone who sees the wall display sees it, so leave out anything private."
        footer={<ButtonPrimary type="submit" form="home-tile" disabled={add.isPending || edit.isPending}>{editing ? 'Save' : 'Allow'}</ButtonPrimary>}
      >
        {(open === 'new' || editing) && (
          <TileForm key={editing ? `${editing.id}:${String(editing.version)}` : 'new'} tile={editing} onSave={save}>
            <EditError error={editing ? edit.error : add.error} />
          </TileForm>
        )}
      </EditSheet>
      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove ${removing.label}?` : ''}
        description={`It leaves the wall display, and ${APP_NAME} drops what your home still sends for it.`}
        confirmLabel="Remove"
        tone="danger"
        pending={remove.isPending}
        error={remove.error ? errorMessage(remove.error) : undefined}
        onCancel={() => { setRemoving(null); remove.reset(); }}
        onConfirm={() => {
          if (!removing) return;
          remove.mutate({ params: { ...idempotencyKey(), path: { tileId: removing.id } } }, { onSuccess: () => { setRemoving(null); close(); } });
        }}
      />
    </ListDetail>
  );
}

/** Add or edit: started from one version of the tile (keyed by it, so a newer one starts again). */
function TileForm({ tile, children, onSave }: { tile: HomeTile | undefined; children: ReactNode; onSave: (body: TileBody) => void }) {
  const [label, setLabel] = useState(tile?.label ?? '');
  const [kind, setKind] = useState<HomeTile['kind']>(tile?.kind ?? 'fahrenheit');
  const [key, setKey] = useState(tile?.key ?? '');
  useDraft({ label, kind, key });
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    onSave({ key, label: label.trim(), kind });
  };
  return (
    <form id="home-tile" onSubmit={submit} className="grid gap-5" aria-label={tile ? 'Edit tile' : 'Allow a tile'}>
      {children}
      <Input label="Name on the wall" value={label} onChange={(e) => { setLabel(e.target.value); }} placeholder="Kitchen" maxLength={40} required />
      <Field label="What it shows" htmlFor="tile-kind">
        <select id="tile-kind" value={kind} onChange={(e) => { setKind(e.target.value as HomeTile['kind']); }}>
          {Object.entries(kindLabels).map(([k, words]) => (
            <option key={k} value={k}>{words}</option>
          ))}
        </select>
      </Field>
      <Input label="Sent as" hint="The name your smart-home system sends it under." placeholder="kitchen-temperature" value={key} onChange={(e) => { setKey(e.target.value); }} {...HOUSE_KEY} required />
    </form>
  );
}
