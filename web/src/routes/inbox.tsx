import { useQueryClient } from '@tanstack/react-query';
import { Inbox } from 'lucide-react';
import { useState } from 'react';

import { Button, ChoiceGroup, EmptyState, List, ListRow, Notice, PageHeader, pointsLabel, ProfileAvatar, Section, TwoColumns, Textarea } from '@app/design';

import { $api, errorMessage, idempotencyKey, type InboxItem } from '../api/client';
import { useFamilyTime } from '../offline/clock';
import { EditSheet, useOpenEditor } from '../edits';
import { useProposals } from './claude/proposals';
import { timeChoices } from './screen-time-logic';
import { TV_REFRESH_MS } from './tv';
import { TvsAsking } from './tvs';

export const REJECT_REASON_MAX = 200;

const kindLabels: Record<InboxItem['kind'], string> = {
  completion: 'Chore',
  routine: 'Routine',
  redemption: 'Reward',
  time_request: 'Time request',
};

const when = { weekday: 'short', hour: 'numeric', minute: '2-digit' } as const;

// Manage: what the children finished, oldest first. Approving pays the points; sending back
// leaves the chore on the child's list with the reason beside it.
export function InboxPage() {
  const choose = useOpenEditor();
  const time = useFamilyTime(when);
  const queryClient = useQueryClient();
  // As often as the TVs page: a TV asking "Who's watching?" is waiting to go online.
  const inbox = $api.useQuery('get', '/inbox', {}, { refetchInterval: TV_REFRESH_MS });
  const proposals = useProposals();
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['get', '/inbox'] });
  const approve = $api.useMutation('post', '/inbox/{itemId}/approve', { onSettled: refresh });
  const reject = $api.useMutation('post', '/inbox/{itemId}/reject', { onSettled: refresh });
  const answer = $api.useMutation('post', '/inbox/{itemId}/answer', { onSettled: refresh });
  const [sendingBack, setSendingBack] = useState<InboxItem | null>(null);
  const [reason, setReason] = useState('');

  const busy = approve.isPending || reject.isPending || answer.isPending;
  const error = approve.error ?? reject.error ?? answer.error;
  const items = inbox.data?.items ?? [];

  const sendBack = () => {
    if (!sendingBack) return;
    const trimmed = reason.trim();
    reject.mutate(
      { params: { ...idempotencyKey(), path: { itemId: sendingBack.id } }, body: trimmed ? { reason: trimmed } : {} },
      { onSuccess: () => { setSendingBack(null); setReason(''); } },
    );
  };

  const header = (
    <>
      <PageHeader title="Inbox" description={proposals.waiting
        ? items.length ? 'Children’s requests come first. Check Claude’s suggestions before adding them.' : 'Check Claude’s suggestions before adding them.'
        : 'Approve what the children finished. Oldest first.'} />
      {error && <Notice tone="error">{errorMessage(error)}</Notice>}
    </>
  );
  const tvs = <TvsAsking list={inbox.data?.tvs} />;
  const closeDetail = () => {
    setSendingBack(null);
    setReason('');
  };
  const waiting = items.length > 0 ? (
    <Section title="Waiting for you" count={items.length}>
      <List aria-label="Waiting for you">
        {items.map((item) => {
          const meta = [item.child.name, item.points === undefined ? null : item.kind === 'redemption' ? `costs ${pointsLabel(item.points)}` : pointsLabel(item.points), kindLabels[item.kind], time(item.submittedAt)]
            .filter(Boolean)
            .join(' · ');
          return (
            <ListRow
              key={item.id}
              aria-current={item.id === sendingBack?.id || undefined}
              stackOnNarrow
              leading={<ProfileAvatar name={item.child.name} color={item.child.color} size="small" aria-hidden="true" />}
              title={item.title}
              meta={meta}
              trailing={
                item.kind === 'time_request' ? (
                  // One tap answers: how much more time, or no.
                  <ChoiceGroup
                    label={`More time for ${item.child.name}?`}
                    busy={busy}
                    choices={timeChoices.map((c) => (c.value === 'no' ? { ...c, variant: 'quiet' as const } : c))}
                    onChoose={(choice) => { answer.mutate({ params: { ...idempotencyKey(), path: { itemId: item.id } }, body: { choice } }); }}
                  />
                ) : (
                <>
                  <Button variant="danger" disabled={busy} aria-label={`Send back: ${item.title} (${item.child.name})`} onClick={choose(() => { setSendingBack(item); })}>
                    Send back…
                  </Button>
                  <Button
                    variant="primary"
                    disabled={busy || (item.id === sendingBack?.id)}
                    aria-label={`Approve: ${item.title} (${item.child.name})`}
                    onClick={() => { approve.mutate({ params: { ...idempotencyKey(), path: { itemId: item.id } }, body: {} }); }}
                  >
                    Approve
                  </Button>
                </>
                )
              }
            />
          );
        })}
      </List>
    </Section>
  ) : (
    inbox.isSuccess && !inbox.data.tvs.tvs.length && !proposals.waiting && !proposals.checking && (
      <EmptyState variant="surface" icon={Inbox} title="Nothing waiting" description={proposals.on
        ? 'Requests from the children and suggestions from Claude will show here.'
        : 'When a child finishes a chore or routine, or asks for more iPad time, it shows here.'} />
    )
  );
  const detail = (
    <EditSheet
      key={sendingBack?.id}
      draft={reason}
      open={sendingBack !== null}
      onClose={closeDetail}
      title={sendingBack ? `Send back ${sendingBack.title}?` : ''}
      description={
        sendingBack &&
        (sendingBack.kind === 'redemption'
          ? `${sendingBack.child.name} doesn’t get it, and the points come back.`
          : `${sendingBack.child.name} can tick it again. No points are given.`)
      }
      footer={<Button variant="danger" disabled={reject.isPending} onClick={sendBack}>Send back</Button>}
    >
      <Textarea
        label={sendingBack ? `Reason for ${sendingBack.child.name} (optional)` : 'Reason (optional)'}
        hint={`Shown on their list. Up to ${String(REJECT_REASON_MAX)} characters.`}
        maxLength={REJECT_REASON_MAX}
        value={reason}
        onChange={(e) => { setReason(e.target.value); }}
      />
    </EditSheet>
  );
  return (
    <TwoColumns secondary={<>{tvs}{proposals.content}</>}>
      {header}
      {waiting}
      {detail}
    </TwoColumns>
  );
}
