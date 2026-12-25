import { useQueryClient } from '@tanstack/react-query';
import { useState, type SyntheticEvent } from 'react';

import { MonitorSmartphone } from 'lucide-react';

import { Button, ButtonPrimary, Checkbox, CheckboxGroup, CodeInput, ConfirmDialog, EmptyState, Field, Input, List, ListRow, Notice, PageHeader, Section, Sheet } from '@app/design';

import { $api, errorMessage, idempotencyKey, useAttempts, type Display, type DisplayScope } from '../api/client';
import { RouterButtonLink } from '../link';
import { useReauth } from './reauth';
import { missingCards, type View } from './views';
import { cardLabels } from './wall-view';

const scopeLabels: Record<DisplayScope, string> = {
  today: 'Today',
  tv: 'TV',
  calendar: 'Calendar',
  meals: 'Meals',
  home: 'Home tiles',
};

// Manage: pair a wall display by its code, see the paired ones, unpair one.
export function DisplaysPage() {
  const queryClient = useQueryClient();
  const displays = $api.useQuery('get', '/displays');
  const views = $api.useQuery('get', '/views');
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['get', '/displays'] });
  const create = $api.useMutation('post', '/displays', { onSuccess: refresh });
  const revoke = $api.useMutation('delete', '/displays/{displayId}', { onSuccess: refresh });
  const [code, setCode] = useState('');
  const [name, setName] = useState('');
  const [scopes, setScopes] = useState<DisplayScope[]>(['today']);
  const [pairing, setPairing] = useState(false);
  const [choosing, setChoosing] = useState<Display | null>(null);
  const [unpairing, setUnpairing] = useState<Display | null>(null);
  const attempts = useAttempts();
  const reauth = useReauth();

  const pair = (body: { code: string; name: string; scopes: DisplayScope[] }) => {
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
    pair({ code, name, scopes });
  };

  const openPair = () => { reauth.first(() => { create.reset(); setPairing(true); }); };

  return (
    <>
      <PageHeader
        title="Displays"
        description="Wall displays show the family’s day. Pair one with the code it shows."
        actions={
          <>
            <ButtonPrimary onClick={openPair}>Pair a display</ButtonPrimary>
            <RouterButtonLink to="/views" variant="quiet">Views</RouterButtonLink>
          </>
        }
      />
      {displays.isError && <Notice tone="error">{errorMessage(displays.error)}</Notice>}
      {displays.data?.length ? (
        <Section title="Paired displays" count={displays.data.length}>
          <List aria-label="Paired displays">
            {displays.data.map((d) => (
              <ListRow
                key={d.id}
                leading={<MonitorSmartphone aria-hidden="true" size={22} />}
                title={d.name}
                stackOnNarrow
                meta={`${views.data?.views.find((v) => v.id === d.viewId)?.name ?? 'Standard wall'} · may show ${d.scopes.map((s) => scopeLabels[s]).join(', ')}${d.madeBy ? ` · paired by ${d.madeBy.name}` : ''}`}
                trailing={
                  <>
                    <Button variant="quiet" aria-label={`Choose the view for ${d.name}`} onClick={() => { setChoosing(d); }}>
                      Choose view
                    </Button>
                    <Button variant="quiet" aria-label={`Unpair ${d.name}`} onClick={() => { setUnpairing(d); }}>
                      Unpair…
                    </Button>
                  </>
                }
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
            action={<ButtonPrimary onClick={openPair}>Pair a display</ButtonPrimary>}
          />
        )
      )}
      <Sheet
        open={pairing}
        onClose={() => { setPairing(false); }}
        title="Pair a display"
        description="Open /display on the wall display; it shows a six-letter code."
        footer={
          <>
            <Button onClick={() => { setPairing(false); }}>Cancel</Button>
            <ButtonPrimary type="submit" form="display-pair" disabled={create.isPending || scopes.length === 0}>Pair display</ButtonPrimary>
          </>
        }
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
        </form>
      </Sheet>
      {choosing && <ChooseView display={choosing} views={views.data?.views ?? []} onClose={() => { setChoosing(null); }} />}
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
          revoke.mutate({ params: { ...idempotencyKey(), path: { displayId: unpairing.id } } }, { onSuccess: () => { setUnpairing(null); } });
        }}
      />
      {reauth.dialog}
    </>
  );
}

/** What one display shows: a view, or the standard wall. */
function ChooseView({ display, views, onClose }: { display: Display; views: View[]; onClose: () => void }) {
  const queryClient = useQueryClient();
  const save = $api.useMutation('put', '/displays/{displayId}/view', { onSuccess: () => queryClient.invalidateQueries({ queryKey: ['get', '/displays'] }) });
  const attempts = useAttempts();
  const [viewId, setViewId] = useState(display.viewId ?? '');
  const missing = missingCards(views.find((v) => v.id === viewId), display);
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    save.mutate(
      { params: { ...attempts.params(viewId), path: { displayId: display.id } }, body: { viewId: viewId || null } },
      { onSettled: attempts.settleIfAnswered(viewId), onSuccess: onClose },
    );
  };
  return (
    <Sheet
      open
      onClose={onClose}
      title={`What ${display.name} shows`}
      footer={
        <>
          <Button onClick={onClose}>Cancel</Button>
          <ButtonPrimary type="submit" form="display-view" disabled={save.isPending}>Save</ButtonPrimary>
        </>
      }
    >
      <form id="display-view" onSubmit={submit} className="grid gap-5" aria-label={`View for ${display.name}`}>
        {save.error && <Notice tone="error">{errorMessage(save.error)}</Notice>}
        <Field label="View" htmlFor="view" hint="Make your own under Views.">
          <select id="view" value={viewId} onChange={(e) => { setViewId(e.target.value); }}>
            <option value="">Standard wall</option>
            {views.map((v) => (
              <option key={v.id} value={v.id}>{v.name}</option>
            ))}
          </select>
        </Field>
        {missing.length > 0 && (
          <Notice tone="attention">
            {`${display.name} isn’t allowed to show ${missing.map((k) => cardLabels[k].title).join(' or ')}, so that stays away. To allow it, unpair this display and pair it again.`}
          </Notice>
        )}
      </form>
    </Sheet>
  );
}
