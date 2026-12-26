import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { Button, ChoiceGroup, ConfirmDialog, List, ListRow, Notice, Section, Tag } from '@app/design';

import { $api, errorMessage, idempotencyKey, meQuery, useAttempts } from '../api/client';
import type { components } from '../api/schema.gen';
import { useFamilyTime } from '../offline/clock';
import { useReauth } from './reauth';

type Phone = components['schemas']['PhoneSession'];

const when = { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' } as const;

/** Manage → Devices: the parents' phones that are signed in with the app, and signing one out. */
export function Phones() {
  const time = useFamilyTime(when);
  const queryClient = useQueryClient();
  const myId = useQuery(meQuery).data?.adult.id;
  const phones = $api.useQuery('get', '/phones');
  const revoke = $api.useMutation('delete', '/phones/{phoneSessionId}', {
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['get', '/phones'] }),
  });
  const attempts = useAttempts();
  const reauth = useReauth();
  const [leaving, setLeaving] = useState<Phone | null>(null);
  const list = phones.data?.items ?? [];

  const signOut = (phone: Phone) => {
    revoke.mutate(
      { params: { ...attempts.params(phone.id), path: { phoneSessionId: phone.id } } },
      { onSettled: attempts.settleIfAnswered(phone.id), onSuccess: () => { setLeaving(null); } },
    );
  };

  return (
    <Section title="Phones" count={list.length} description="Parents’ phones that are signed in with the app.">
      {phones.isError && <Notice tone="error">{errorMessage(phones.error)}</Notice>}
      {phones.isSuccess && list.length === 0 && <p className="m-0 text-muted-foreground">No phone is signed in.</p>}
      {list.length > 0 && (
        <List aria-label="Parents’ phones">
          {list.map((p) => (
            <ListRow
              key={p.id}
              stackOnNarrow
              title={p.name}
              meta={[`${p.adultName}’s`, p.lastUsedAt ? `seen ${time(p.lastUsedAt)}` : 'not seen yet'].join(' · ')}
              trailing={
                <>
                  {p.current && <Tag tone="info">This phone</Tag>}
                  <Button variant="danger" aria-label={`Sign out ${p.name}`} onClick={() => { reauth.first(() => { revoke.reset(); setLeaving(p); }); }}>
                    Sign out…
                  </Button>
                </>
              }
            />
          ))}
        </List>
      )}
      {list.some((p) => p.adultId === myId) && <Pause />}
      <ConfirmDialog
        open={leaving !== null}
        title={leaving ? `Sign out ${leaving.name}?` : ''}
        description={leaving?.current ? 'This is the phone you’re using. It signs out at once and gets no more notifications.' : 'It signs out at once and gets no more notifications. To use it again, sign in on the phone.'}
        confirmLabel="Sign out"
        tone="danger"
        pending={revoke.isPending}
        error={revoke.error ? errorMessage(revoke.error) : undefined}
        onCancel={() => { setLeaving(null); }}
        onConfirm={() => { if (leaving) signOut(leaving); }}
      />
      {reauth.dialog}
    </Section>
  );
}

const hours = { '1': '1 hour', '8': '8 hours', '24': '1 day', '168': '1 week' };

/** The signed-in parent's own notifications, on all their phones: off for a while. */
function Pause() {
  const time = useFamilyTime(when);
  const queryClient = useQueryClient();
  const mute = $api.useQuery('get', '/push/mute');
  const save = $api.useMutation('put', '/push/mute', {
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['get', '/push/mute'] }),
  });
  const set = (until: string | null) => { save.mutate({ params: idempotencyKey(), body: { until } }); };
  if (!mute.data) return null;
  const { mutedUntil } = mute.data;
  return (
    <div className="grid gap-3">
      <p className="m-0 text-muted-foreground">
        {mutedUntil ? `Your phones get no notifications until ${time(mutedUntil)}.` : 'Pause notifications on your own phones for:'}
      </p>
      {save.error && <Notice tone="error">{errorMessage(save.error)}</Notice>}
      {mutedUntil ? (
        <div>
          <Button disabled={save.isPending} onClick={() => { set(null); }}>Turn back on</Button>
        </div>
      ) : (
        <ChoiceGroup
          label="Pause your notifications for"
          busy={save.isPending}
          onChoose={(h) => { set(new Date(Date.now() + Number(h) * 3_600_000).toISOString()); }}
          choices={Object.entries(hours).map(([value, label]) => ({ value, label }))}
        />
      )}
    </div>
  );
}
