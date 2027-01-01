import { useQueryClient } from '@tanstack/react-query';
import { useState, type ReactNode, type SyntheticEvent } from 'react';

import { Button, ButtonPrimary, Input, Notice, PageHeader, Panel, TwoColumns } from '@app/design';

import { APP_NAME } from '../app-name';
import { $api, errorMessage, useAttempts } from '../api/client';
import { useDraft } from '../edits';
import type { components } from '../api/schema.gen';
import { RouterButtonLink } from '../link';
import { ClaudePanel } from './claude/settings';
import { EditError } from './edit-error';
import { HelpPanel } from './help/start';
import { useReauth } from './reauth';

type Household = components['schemas']['Household'];

// IANA Area/City zones (and UTC): the only names the server takes.
const timeZones = ['UTC', ...Intl.supportedValuesOf('timeZone').filter((z) => z.includes('/'))];

// Manage: the household's name and the time zone its day follows.
export function HouseholdPage() {
  const queryClient = useQueryClient();
  const household = $api.useQuery('get', '/household');
  // A new zone moves the household day: everything shown may change. A stale save refetches too.
  const refresh = () => queryClient.invalidateQueries();
  const save = $api.useMutation('patch', '/household', { onSuccess: refresh, onError: refresh });
  const attempts = useAttempts();
  const [saved, setSaved] = useState(false);

  const submit = (h: Household, body: { name: string; timeZone: string }) => {
    const attempt = `household:${JSON.stringify(body)}:${String(h.version)}`;
    setSaved(false);
    save.mutate(
      { params: attempts.params(attempt), body: { ...body, expectedVersion: h.version } },
      { onSettled: attempts.settleIfAnswered(attempt), onSuccess: () => { setSaved(true); } },
    );
  };

  return (
    <TwoColumns keepPlace secondary={<><HelpPanel /><ClaudePanel /><Export /><SinceSwitch /></>}>
      <PageHeader title="Household" description="The name everyone sees, and the time zone the household’s day follows." />
      {household.data && (
        <HouseholdForm key={household.data.version} household={household.data} pending={save.isPending} onSave={(body) => { submit(household.data, body); }}>
          <EditError error={save.error} />
          {saved && !save.error && <Notice tone="success">Saved.</Notice>}
        </HouseholdForm>
      )}
    </TwoColumns>
  );
}

/** One file with everything the family has here. */
function Export() {
  const reauth = useReauth();
  const file = $api.useQuery('get', '/household/export', { parseAs: 'blob' }, { enabled: false, gcTime: 0, retry: false });
  const download = async () => {
    const { data, error } = await file.refetch();
    if (error) { reauth.ask(error); return; }
    if (!data) return;
    const url = URL.createObjectURL(data);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${APP_NAME.toLowerCase().replaceAll(' ', '-')}-${new Date().toLocaleDateString('en-CA')}.json`;
    link.click();
    setTimeout(() => { URL.revokeObjectURL(url); }, 60_000);
  };
  return (
    <Panel className="mt-6 max-w-xl" heading="Your family’s data" description={`Everything ${APP_NAME} has about your family, in one file you can keep: the children, their chores, what was done, and every point.`}>
      {file.error && !reauth.needsSignIn(file.error) && <Notice tone="error">{errorMessage(file.error)}</Notice>}
      <div>
        <Button disabled={file.isFetching} onClick={() => { reauth.first(() => { void download(); }); }}>Download</Button>
      </div>
      {reauth.dialog}
    </Panel>
  );
}

/** Only for a family that had another app before, and might go back to it. */
function SinceSwitch() {
  const since = $api.useQuery('get', '/household/since-switch', {}, { retry: false });
  if (!since.data) return null;
  return (
    <Panel className="mt-6 max-w-xl" heading="The app you had before" description="What has changed here since you moved: points, screen time and what was done. You need it only if you go back.">
      <div>
        <RouterButtonLink to="/since-switch">See what changed</RouterButtonLink>
      </div>
    </Panel>
  );
}

function HouseholdForm({ household, pending, onSave, children }: { household: Household; pending: boolean; onSave: (body: { name: string; timeZone: string }) => void; children: ReactNode }) {
  const [name, setName] = useState(household.name);
  const [timeZone, setTimeZone] = useState(household.timeZone);
  useDraft({ name, timeZone });
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    onSave({ name, timeZone });
  };
  return (
    <Panel className="max-w-xl">
    <form onSubmit={submit} className="grid gap-6" aria-label="Household settings">
      {children}
      <Input label="Name" value={name} onChange={(e) => { setName(e.target.value); }} maxLength={80} hint="On the wall display and the children’s screens." required />
      <Input
        label="Time zone"
        list="time-zones"
        value={timeZone}
        onChange={(e) => { setTimeZone(e.target.value); }}
        hint="The household day starts at midnight here: chores reset at midnight in this zone."
        required
      />
      <datalist id="time-zones">
        {timeZones.map((z) => (
          <option key={z} value={z} />
        ))}
      </datalist>
      <div>
        <ButtonPrimary type="submit" disabled={pending}>Save</ButtonPrimary>
      </div>
    </form>
    </Panel>
  );
}
