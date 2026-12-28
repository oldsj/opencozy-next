import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { Gift } from 'lucide-react';

import { Button, ButtonPrimary, ConfirmDialog, EmptyState, List, ListRow, PageHeader, pointsLabel, ProfileAvatar, Section, TwoColumns } from '@app/design';

import { $api, errorMessage, useAttempts } from '../api/client';
import { RouterButtonLink } from '../link';
import type { components } from '../api/schema.gen';
import { dateLabel, useFamilyTime } from '../offline/clock';
import { EditError } from './edit-error';

type RedemptionRow = components['schemas']['RedemptionRow'];

const when = { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' } as const;

/** What cancelling gives back, as the server works it out: all of it, or screen time's unused share rounded down. */
export function refundFor(r: Pick<RedemptionRow, 'status' | 'cost' | 'minutes' | 'usedMinutes' | 'cancellable'>): number {
  // Imported screen time has no record of its own (its time is in the child's balance): no cancel.
  if (!r.cancellable) return 0;
  if (r.status === 'approved') return r.cost;
  if (r.status !== 'fulfilled' || r.minutes === undefined || r.minutes === 0) return 0;
  const left = r.minutes - Math.min(r.usedMinutes ?? 0, r.minutes);
  return Math.floor((r.cost * left) / r.minutes);
}

function meta(r: RedemptionRow, time: (iso: string) => string): string {
  const at = r.cancelledAt ?? r.fulfilledAt ?? r.requestedAt;
  const used = r.minutes === undefined ? null : `${String(r.usedMinutes ?? 0)} of ${String(r.minutes)} min used`;
  const back = r.refundedPoints > 0 ? `${pointsLabel(r.refundedPoints)} back` : null;
  return [r.child.name, pointsLabel(r.cost), at === undefined ? dateLabel(r.day) : time(at), used, back].filter(Boolean).join(' · ');
}

// Manage: rewards an adult said yes to, to give; what was given; what was cancelled. Cancelling
// gives the points back (screen time: the share not used yet).
export function RedemptionsPage() {
  const time = useFamilyTime(when);
  const queryClient = useQueryClient();
  // One list per section: each has its own cap of 200, so newer history can't push a reward still
  // to give out of view, and asks still waiting or turned down don't use up the room.
  const approved = $api.useQuery('get', '/redemptions', { params: { query: { status: 'approved' } } });
  const fulfilled = $api.useQuery('get', '/redemptions', { params: { query: { status: 'fulfilled' } } });
  const cancelledList = $api.useQuery('get', '/redemptions', { params: { query: { status: 'cancelled' } } });
  const refresh = async () => {
    await queryClient.invalidateQueries({ queryKey: ['get', '/redemptions'] });
    await queryClient.invalidateQueries({ queryKey: ['get', '/today'] });
  };
  const fulfil = $api.useMutation('post', '/redemptions/{redemptionId}/fulfil', { onSettled: refresh });
  const cancel = $api.useMutation('post', '/redemptions/{redemptionId}/cancel', { onSettled: refresh });
  // The id, not a snapshot: after a refetch (a version conflict, say) the dialog shows the row as
  // it is now, and closes if it can no longer be cancelled.
  const [cancellingId, setCancellingId] = useState<string | null>(null);
  const attempts = useAttempts();

  const toGive = approved.data?.redemptions ?? [];
  const given = fulfilled.data?.redemptions ?? [];
  const cancelled = cancelledList.data?.redemptions ?? [];
  const loaded = approved.isSuccess && fulfilled.isSuccess && cancelledList.isSuccess;
  const found = cancellingId === null ? undefined : [...toGive, ...given].find((r) => r.id === cancellingId);
  const cancelling = found && refundFor(found) > 0 ? found : null;
  const setCancelling = (r: RedemptionRow | null) => { setCancellingId(r?.id ?? null); };
  const avatar = (r: RedemptionRow) => <ProfileAvatar name={r.child.name} color={r.child.color} size="small" aria-hidden="true" />;

  const give = (r: RedemptionRow) => {
    const attempt = `fulfil:${r.id}:${String(r.version)}`;
    fulfil.mutate(
      { params: { ...attempts.params(attempt), path: { redemptionId: r.id } }, body: { expectedVersion: r.version } },
      { onSettled: attempts.settleIfAnswered(attempt) },
    );
  };
  const confirmCancel = () => {
    if (!cancelling) return;
    const attempt = `cancel:${cancelling.id}:${String(cancelling.version)}`;
    cancel.mutate(
      { params: { ...attempts.params(attempt), path: { redemptionId: cancelling.id } }, body: { expectedVersion: cancelling.version } },
      { onSettled: attempts.settleIfAnswered(attempt), onSuccess: () => { setCancelling(null); } },
    );
  };
  const back = cancelling ? refundFor(cancelling) : 0;
  const partly = cancelling?.status === 'fulfilled';

  const past = (
    <>
      {given.length > 0 && (
        <Section title="Given" count={given.length}>
          <List aria-label="Given">
            {given.map((r) => (
              <ListRow
                key={r.id}
                stackOnNarrow
                leading={avatar(r)}
                title={r.title}
                meta={meta(r, time)}
                trailing={
                  refundFor(r) > 0 ? (
                    <Button variant="quiet" aria-label={`Cancel the rest of ${r.title} for ${r.child.name}, ${pointsLabel(refundFor(r))} back`} onClick={() => { cancel.reset(); setCancelling(r); void fulfilled.refetch(); /* a TV may have run since */ }}>
                      Cancel the rest…
                    </Button>
                  ) : undefined
                }
              />
            ))}
          </List>
        </Section>
      )}
      {cancelled.length > 0 && (
        <Section title="Canceled" count={cancelled.length}>
          <List aria-label="Canceled">
            {cancelled.map((r) => (
              <ListRow key={r.id} muted leading={avatar(r)} title={r.title} meta={meta(r, time)} />
            ))}
          </List>
        </Section>
      )}
    </>
  );
  return (
    <TwoColumns secondary={past}>
      <PageHeader title="Chosen rewards" description="Approved rewards to give, and what’s been given." actions={<RouterButtonLink to="/rewards">All rewards</RouterButtonLink>} />
      <EditError error={fulfil.error} />
      {loaded && toGive.length + given.length + cancelled.length === 0 && <EmptyState variant="surface" icon={Gift} title="Nothing chosen yet" description="Rewards you approve in the inbox show here, to give." />}
      {toGive.length > 0 && (
        <Section title="To give" count={toGive.length}>
          <List aria-label="To give">
            {toGive.map((r) => (
              <ListRow
                key={r.id}
                stackOnNarrow
                leading={avatar(r)}
                title={r.title}
                meta={meta(r, time)}
                trailing={
                  <>
                    <Button variant="quiet" aria-label={`Cancel ${r.title} for ${r.child.name} and refund`} onClick={() => { cancel.reset(); setCancelling(r); }}>
                      Cancel and refund…
                    </Button>
                    <ButtonPrimary aria-label={`Mark ${r.title} as given to ${r.child.name}`} disabled={fulfil.isPending} onClick={() => { give(r); }}>
                      Given
                    </ButtonPrimary>
                  </>
                }
              />
            ))}
          </List>
        </Section>
      )}
      <ConfirmDialog
        open={cancelling !== null}
        title={cancelling ? (partly ? `Cancel the rest of ${cancelling.child.name}’s ${cancelling.title}?` : `Cancel ${cancelling.title} for ${cancelling.child.name}?`) : ''}
        description={
          cancelling
            ? partly
              ? `${cancelling.child.name} has used ${String(cancelling.usedMinutes ?? 0)} of ${String(cancelling.minutes ?? 0)} minutes. The minutes left are removed and ${cancelling.child.name} gets ${pointsLabel(back)} back.`
              : `${cancelling.child.name} gets ${pointsLabel(back)} back.`
            : ''
        }
        confirmLabel={`Cancel and refund ${pointsLabel(back)}`}
        cancelLabel="Keep it"
        tone="danger"
        pending={cancel.isPending}
        error={cancel.error ? errorMessage(cancel.error) : undefined}
        onCancel={() => { setCancelling(null); cancel.reset(); }}
        onConfirm={confirmCancel}
      />
    </TwoColumns>
  );
}
