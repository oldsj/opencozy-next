import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState, type SyntheticEvent } from 'react';

import { ArrowDown, ArrowUp, MonitorSmartphone } from 'lucide-react';

import { Button, ButtonPrimary, Checkbox, CheckboxGroup, CodeInput, ConfirmDialog, EmptyState, Input, List, ListRow, Notice, PageHeader, Section, ListDetail } from '@app/design';

import { $api, errorMessage, idempotencyKey, meQuery, useAttempts, type Display, type DisplayScope } from '../api/client';
import { EditSheet, useOpenEditor } from '../edits';
import { RouterButtonLink } from '../link';
import { useReauth } from './reauth';
import { missingCards, type View } from './views';
import { cardLabels, moved } from './view-cards';

const scopeLabels: Record<DisplayScope, string> = {
  today: 'Today',
  tv: 'TV',
  calendar: 'Calendar',
  meals: 'Meals',
  home: 'Home',
};

const MOST_PAGES = 8;

// Manage: pair a wall display by its code, see the paired ones, unpair one.
export function DisplaysPage() {
  const choose = useOpenEditor();
  const queryClient = useQueryClient();
  const displays = $api.useQuery('get', '/displays');
  const views = $api.useQuery('get', '/views');
  const me = useQuery(meQuery).data?.adult.id;
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['get', '/displays'] });
  const create = $api.useMutation('post', '/displays', { onSuccess: refresh });
  const revoke = $api.useMutation('delete', '/displays/{displayId}', { onSuccess: refresh });
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<DisplayScope[]>(['today']);
  const [mine, setMine] = useState(false);
  const [pairing, setPairing] = useState(false);
  const [choosing, setChoosing] = useState<Display | null>(null);
  const [unpairing, setUnpairing] = useState<Display | null>(null);
  const attempts = useAttempts();
  const reauth = useReauth();

  const pair = (body: { code: string; name: string; scopes: DisplayScope[]; mine: boolean }) => {
    const attempt = JSON.stringify(body);
    create.mutate(
      { params: attempts.params(attempt), body },
      {
        onSettled: attempts.settleIfAnswered(attempt),
        onSuccess: () => { setCode(''); setName(''); setPairing(false); },
        onError: reauth.ask,
      },
    );
  };
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    pair({ code, name, scopes, mine });
  };

  const about = (d: Display) => {
    if (d.owner && d.owner.id !== me) return `only for ${d.owner.name}`;
    const names = d.viewIds.flatMap((id) => views.data?.views.find((v) => v.id === id)?.name ?? []);
    const shows = d.viewIds.length === 0 ? 'Standard wall' : names.join(', ') || (d.viewIds.length === 1 ? '1 view' : `${String(d.viewIds.length)} views`);
    return `${d.owner ? 'only for you · ' : ''}${shows}`;
  };

  const openPair = () => { reauth.first(() => { create.reset(); setName(''); setCode(''); setScopes(['today']); setMine(false); setPairing(true); }); };

  return (
    <ListDetail prompt="Choose a display to set its views">
      <PageHeader
        title="Displays"
        description="Wall displays show the family’s day. Pair one with the code it shows."
        actions={
          <>
            <ButtonPrimary onClick={choose(openPair)}>Pair a display</ButtonPrimary>
            <RouterButtonLink to="/views" variant="quiet">Views</RouterButtonLink>
          </>
        }
      />
      {displays.isError && <Notice tone="error">{errorMessage(displays.error)}</Notice>}
      {views.isError && <Notice tone="error" actions={<Button onClick={() => { void views.refetch(); }}>Try again</Button>}>{errorMessage(views.error)}</Notice>}
      {displays.data?.length ? (
        <Section title="Paired displays" count={displays.data.length}>
          <List aria-label="Paired displays">
            {displays.data.map((d) => (
              <ListRow
                key={d.id}
                leading={<MonitorSmartphone aria-hidden="true" size={22} />}
                title={d.name}
                meta={`${about(d)} · may show ${d.scopes.map((s) => scopeLabels[s]).join(', ')}${d.madeBy ? ` · paired by ${d.madeBy.name}` : ''}`}
                action={{ label: `Choose the views for ${d.name}`, current: choosing?.id === d.id, onClick: choose(() => { setChoosing(d); }) }}
              />
            ))}
          </List>
        </Section>
      ) : (
        displays.isSuccess && (
          <EmptyState
            variant="surface"
            icon={MonitorSmartphone}
            title="No displays yet"
            description="Open this app’s /display page on the wall display: it shows a code to pair it with."
            action={<ButtonPrimary onClick={choose(openPair)}>Pair a display</ButtonPrimary>}
          />
        )
      )}
      <EditSheet
        draft={{ name, code, scopes, mine }}
        open={pairing}
        onClose={() => { setPairing(false); }}
        title="Pair a display"
        description="Open /display on the wall display; it shows a six-letter code."
        footer={<ButtonPrimary type="submit" form="display-pair" disabled={create.isPending || scopes.length === 0}>Pair display</ButtonPrimary>}
      >
        <form id="display-pair" onSubmit={submit} className="grid gap-5" aria-label="Pair a display">
          {create.error && !reauth.needsSignIn(create.error) && <Notice tone="error">{errorMessage(create.error)}</Notice>}
          <CodeInput label="Code on the display" value={code} onChange={(e) => { setCode(e.target.value.toUpperCase()); }} required />
          <Input label="Name" value={name} onChange={(e) => { setName(e.target.value); }} placeholder="Kitchen" maxLength={80} required />
          <CheckboxGroup legend="May show" description="Today is on every display.">
            {(Object.keys(scopeLabels) as DisplayScope[]).map((s) => (
              <Checkbox
                key={s}
                label={scopeLabels[s]}
                // Today is always on: every display shows it.
                checked={s === 'today' || scopes.includes(s)}
                disabled={s === 'today'}
                onChange={(e) => { setScopes(e.target.checked ? [...scopes, s] : scopes.filter((x) => x !== s)); }}
              />
            ))}
          </CheckboxGroup>
          <Checkbox label="Only for me" hint="Such as the screen on your desk: only you choose what it shows, and it can show views that are only for you." checked={mine} onChange={(e) => { setMine(e.target.checked); }} />
        </form>
      </EditSheet>
      {choosing && <ChooseViews key={choosing.id} me={me} onUnpair={() => { setUnpairing(choosing); }} display={choosing} views={views.data?.views} onClose={() => { setChoosing(null); }} />}
      <ConfirmDialog
        open={unpairing !== null}
        title={unpairing ? `Unpair ${unpairing.name}?` : ''}
        description="It stops showing the family's day at once. To use it again, pair it with a new code."
        confirmLabel="Unpair"
        tone="danger"
        pending={revoke.isPending}
        error={revoke.error ? errorMessage(revoke.error) : undefined}
        onCancel={() => { setUnpairing(null); revoke.reset(); }}
        onConfirm={() => {
          if (!unpairing) return;
          revoke.mutate({ params: { ...idempotencyKey(), path: { displayId: unpairing.id } } }, { onSuccess: () => { setUnpairing(null); setChoosing(null); } });
        }}
      />
      {reauth.dialog}
    </ListDetail>
  );
}

/** The pages of one display: views in the order of its tabs, or none for the standard wall. */
function ChooseViews({ display, views, me, onClose, onUnpair }: { onUnpair: () => void; display: Display; views: View[] | undefined; me: string | undefined; onClose: () => void }) {
  const queryClient = useQueryClient();
  const save = $api.useMutation('put', '/displays/{displayId}/views', { onSuccess: () => queryClient.invalidateQueries({ queryKey: ['get', '/displays'] }) });
  const attempts = useAttempts();
  const [viewIds, setViewIds] = useState(display.viewIds);
  const theirs = display.owner !== undefined && display.owner.id !== me;
  // One's own views are only on one's own display.
  const possible = views?.filter((v) => !v.mine || display.owner) ?? [];
  const chosen = viewIds.flatMap((id) => possible.find((v) => v.id === id) ?? []);
  const missing = missingCards(chosen, display);
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    // With one that isn't in the list here yet, which another parent may just have added.
    const body = { viewIds };
    const attempt = JSON.stringify(body);
    save.mutate(
      { params: { ...attempts.params(attempt), path: { displayId: display.id } }, body },
      { onSettled: attempts.settleIfAnswered(attempt), onSuccess: onClose },
    );
  };
  return (
    <EditSheet
      open
      draft={viewIds}
      destructive={<Button variant="danger" onClick={onUnpair}>Unpair…</Button>}
      onClose={onClose}
      title={`What ${display.name} shows`}
      footer={!theirs && <ButtonPrimary type="submit" form="display-views" disabled={save.isPending || !views}>Save</ButtonPrimary>}
    >
      {theirs ? (
        <Notice>{`This is ${display.owner?.name ?? 'another parent'}’s own display. Only they choose what it shows. You can unpair it.`}</Notice>
      ) : (
        <form id="display-views" onSubmit={submit} className="grid gap-5" aria-label={`Views for ${display.name}`}>
          {save.error && <Notice tone="error">{errorMessage(save.error)}</Notice>}
          <CheckboxGroup legend="Views" description="Each one is a page with its own tab. With none it shows the standard wall. Make your own under Views.">
            {possible.map((v) => (
              <Checkbox
                key={v.id}
                label={v.name}
                hint={v.mine ? 'Only for you' : undefined}
                checked={viewIds.includes(v.id)}
                disabled={!viewIds.includes(v.id) && viewIds.length >= MOST_PAGES}
                onChange={(e) => { setViewIds(e.target.checked ? [...viewIds, v.id] : viewIds.filter((id) => id !== v.id)); }}
              />
            ))}
          </CheckboxGroup>
          {chosen.length > 1 && (
            <List aria-label="Order of the pages">
              {chosen.map((v, i) => (
                <ListRow
                  key={v.id}
                  title={v.name}
                  meta={i === 0 ? 'It starts with this one.' : undefined}
                  trailing={
                    <>
                      <Button variant="quiet" aria-label={`Move ${v.name} up`} disabled={i === 0} onClick={() => { setViewIds(moved(viewIds, viewIds.indexOf(v.id), -1)); }}>
                        <ArrowUp aria-hidden="true" size={20} />
                      </Button>
                      <Button variant="quiet" aria-label={`Move ${v.name} down`} disabled={i === chosen.length - 1} onClick={() => { setViewIds(moved(viewIds, viewIds.indexOf(v.id), 1)); }}>
                        <ArrowDown aria-hidden="true" size={20} />
                      </Button>
                    </>
                  }
                />
              ))}
            </List>
          )}
          {missing.length > 0 && (
            <Notice tone="attention">
              {`${display.name} isn’t allowed to show ${missing.map((k) => cardLabels[k].title).join(' or ')}, so that stays away. To allow it, unpair this display and pair it again.`}
            </Notice>
          )}
        </form>
      )}
    </EditSheet>
  );
}
