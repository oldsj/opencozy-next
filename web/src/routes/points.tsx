import { useQueryClient } from '@tanstack/react-query';
import { useState, type SyntheticEvent } from 'react';

import { Button, ButtonPrimary, ConfirmDialog, Input, List, ListRow, Notice, PageHeader, PointsBadge, pointsLabel, ProfileAvatar, Section, SegmentedControl, TwoColumns, Tag } from '@app/design';
import type { TagTone } from '@app/design';

import { $api, errorCode, errorMessage, idempotencyKey, useAttempts, type HistoryEntry } from '../api/client';
import { EditSheet } from '../edits';
import { dateLabel, useFamilyTime } from '../offline/clock';

const kindTags: Record<HistoryEntry['kind'], { label: string; tone: TagTone }> = {
  earned: { label: 'Earned', tone: 'positive' },
  reversed: { label: 'Reversed', tone: 'attention' },
  redeemed: { label: 'Spent', tone: 'info' },
  refunded: { label: 'Refunded', tone: 'neutral' },
  corrected: { label: 'Corrected', tone: 'neutral' },
  one_more_minute: { label: 'iPad', tone: 'neutral' },
};

const when = { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' } as const;

function signed(points: number): string {
  return points > 0 ? `+${String(points)}` : `−${String(Math.abs(points))}`;
}

// Manage: one child's points, newest first. Earned points can be taken back; the reversal is
// its own entry and the original stays, marked reversed.
export function PointsPage({ childId, embedded = false }: { childId: string; embedded?: boolean }) {
  const time = useFamilyTime(when);
  const queryClient = useQueryClient();
  const path = { params: { path: { childId } } };
  const child = $api.useQuery('get', '/children/{childId}', path);
  const history = $api.useQuery('get', '/children/{childId}/history', path);
  const reverse = $api.useMutation('post', '/points/{entryId}/reverse', {
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['get', '/children/{childId}/history', path] }),
  });
  const [reversing, setReversing] = useState<HistoryEntry | null>(null);

  const name = child.data?.name ?? '';
  const summary = (
    <>
      <PageHeader
        title={
          <span className="flex items-center gap-3">
            {child.data && <ProfileAvatar name={name} color={child.data.color} size="small" aria-hidden="true" />}
            {name}’s points
          </span>
        }
        description="Every change, and each ask for one more minute on the iPad, newest first. A reversal never deletes the original."
        actions={
          history.data && (
            <>
              <PointsBadge points={history.data.balance} />
              {child.data && !child.data.archived && <Correct modal={embedded} childId={childId} name={name} balance={history.data.balance} />}
            </>
          )
        }
      />
      {history.isError && <Notice tone="error">{errorMessage(history.error)}</Notice>}
    </>
  );
  const entries = (
    <>
      {history.data && (
        <Section title="History">
          <List aria-label="Points history">
            {history.data.entries.map((entry) => {
              const undone = entry.reversedBy !== undefined;
              const tag = kindTags[entry.kind];
              const at = entry.at === undefined ? dateLabel(entry.day) : time(entry.at);
              // A shield event moves no points; it says where it happened instead.
              const points = entry.kind === 'one_more_minute' ? null : pointsLabel(entry.points, signed(entry.points));
              const meta = [points, at, entry.by === undefined ? null : `by ${entry.by}`, entry.device === undefined ? null : `on ${entry.device}`, entry.reason ?? null]
                .filter(Boolean)
                .join(' · ');
              return (
                <ListRow
                  key={entry.id}
                  stackOnNarrow
                  muted={undone}
                  title={entry.title}
                  meta={undone ? `${meta} · reversed` : meta}
                  trailing={
                    <>
                      <Tag tone={tag.tone}>{tag.label}</Tag>
                      {entry.kind === 'earned' && !undone ? (
                        <Button variant="quiet" aria-label={`Reverse: ${entry.title}, ${at}`} onClick={() => { reverse.reset(); setReversing(entry); }}>
                          Reverse…
                        </Button>
                      ) : null}
                    </>
                  }
                />
              );
            })}
          </List>
        </Section>
      )}
      <ConfirmDialog
        open={reversing !== null}
        title={reversing ? `Take back ${pointsLabel(reversing.points)} for ${reversing.title}?` : ''}
        description={`${name} loses the points. If the chore was for today, it opens again. Taking back points from an earlier day doesn’t reopen today’s chore. The original stays in the history.`}
        confirmLabel="Take back"
        tone="danger"
        pending={reverse.isPending}
        error={reverse.error ? errorMessage(reverse.error) : undefined}
        onCancel={() => { setReversing(null); }}
        onConfirm={() => {
          if (!reversing) return;
          reverse.mutate(
            { params: { ...idempotencyKey(), path: { entryId: reversing.id } }, body: {} },
            { onSuccess: () => { setReversing(null); } },
          );
        }}
      />
    </>
  );
  if (embedded) return <>{summary}{entries}</>;
  return <TwoColumns secondary={entries}>{summary}</TwoColumns>;
}

/** For what no chore or reward explains: so many points more or fewer, and why. */
function Correct({ childId, name, balance, modal }: { modal: boolean; childId: string; name: string; balance: number }) {
  const queryClient = useQueryClient();
  const correct = $api.useMutation('post', '/children/{childId}/points', {
    // Also without an answer: the list then shows whether it counted.
    onSettled: () => queryClient.invalidateQueries({ queryKey: ['get', '/children/{childId}/history', { params: { path: { childId } } }] }),
  });
  const attempts = useAttempts();
  const [step, setStep] = useState<'closed' | 'form' | 'question'>('closed');
  const [direction, setDirection] = useState<'add' | 'take'>('add');
  const [amount, setAmount] = useState('');
  const [reason, setReason] = useState('');

  const taking = direction === 'take';
  const body = { points: taking ? -Number(amount) : Number(amount), reason: reason.trim() };
  const ask = (e: SyntheticEvent) => {
    e.preventDefault();
    correct.reset();
    setStep('question');
  };
  const send = () => {
    // The same change keeps its key until it is answered, so sending it again can't count twice.
    const attempt = JSON.stringify(body);
    correct.mutate(
      { params: { ...attempts.params(attempt), path: { childId } }, body },
      {
        onSettled: attempts.settleIfAnswered(attempt),
        onSuccess: () => { setStep('closed'); setAmount(''); setReason(''); },
      },
    );
  };
  const problem = errorCode(correct.error) === 'not_enough_points'
    ? `${name} has ${pointsLabel(balance)}. You can’t take more than that.`
    : correct.error ? errorMessage(correct.error) : undefined;

  return (
    <>
      <Button onClick={() => { setDirection('add'); setAmount(''); setReason(''); setStep('form'); }} disabled={step !== 'closed'}>Add or take points</Button>
      <EditSheet
        modal={modal}
        draft={{ direction, amount, reason }}
        open={step !== 'closed'}
        onClose={() => { setStep('closed'); }}
        title="Add or take points"
        description={`For what no chore or reward explains. It shows in ${name}’s history with your reason.`}
        footer={
          <>
            <ButtonPrimary type="submit" form="points-correct" disabled={!body.reason}>Continue</ButtonPrimary>
          </>
        }
      >
        <form id="points-correct" onSubmit={ask} className="grid gap-5" aria-label="Add or take points">
          <SegmentedControl
            label="Add or take"
            value={direction}
            onChange={setDirection}
            options={[{ value: 'add', label: 'Add' }, { value: 'take', label: 'Take away' }]}
          />
          <Input label="Points" type="number" inputMode="numeric" min={1} max={10000} value={amount} onChange={(e) => { setAmount(e.target.value); }} required />
          <Input label="Reason" value={reason} onChange={(e) => { setReason(e.target.value); }} maxLength={200} required />
        </form>
      </EditSheet>
      <ConfirmDialog
        open={step === 'question'}
        title={taking ? `Take ${pointsLabel(-body.points)} from ${name}?` : `Give ${name} ${pointsLabel(body.points)}?`}
        description={`Reason: ${body.reason}`}
        confirmLabel={taking ? 'Take points' : 'Add points'}
        cancelLabel="Back"
        tone={taking ? 'danger' : 'default'}
        pending={correct.isPending}
        error={problem}
        onCancel={() => { setStep('form'); }}
        onConfirm={send}
      />
    </>
  );
}
