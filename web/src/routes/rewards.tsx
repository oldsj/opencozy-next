import { useQueryClient } from '@tanstack/react-query';
import { Gift } from 'lucide-react';
import { useState, type ReactNode, type SyntheticEvent } from 'react';

import { Button, ButtonPrimary, ConfirmDialog, EmptyState, Field, Input, List, ListRow, Notice, PageHeader, pointsLabel, SegmentedControl, Tag, ListDetail } from '@app/design';

import { $api, errorMessage, idempotencyKey, useAttempts } from '../api/client';
import { EditSheet, useOpenEditor, useDraft } from '../edits';
import type { components } from '../api/schema.gen';
import { RouterButtonLink } from '../link';
import { EditError } from './edit-error';

type Reward = components['schemas']['Reward'];
type Target = components['schemas']['Target'];
type RewardBody = { title: string; cost: number; kind: 'item' | 'screen_time'; minutes?: number; target?: Target; available: boolean };

// Manage: what the children can spend points on. Removing one keeps its history.
export function RewardsPage() {
  const choose = useOpenEditor();
  const queryClient = useQueryClient();
  const rewards = $api.useQuery('get', '/rewards');
  const refresh = () => queryClient.invalidateQueries({ queryKey: ['get', '/rewards'] });
  const create = $api.useMutation('post', '/rewards', { onSuccess: refresh });
  const archive = $api.useMutation('delete', '/rewards/{rewardId}', { onSuccess: refresh });
  // A stale save refetches, and the form starts again from the newer version.
  const edit = $api.useMutation('put', '/rewards/{rewardId}', { onSuccess: refresh, onError: refresh });
  const [editingId, setEditingId] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [title, setTitle] = useState('');
  const [cost, setCost] = useState('5');
  const [kind, setKind] = useState<'item' | 'screen_time'>('item');
  const [minutes, setMinutes] = useState('20');
  const [target, setTarget] = useState<Target>('ipad');
  const [removing, setRemoving] = useState<{ id: string; title: string } | null>(null);
  const attempts = useAttempts();

  const openAdd = () => { create.reset(); setTitle(''); setCost('5'); setKind('item'); setMinutes('20'); setTarget('ipad'); setAdding(true); };
  const editing = rewards.data?.rewards.find((r) => r.id === editingId);
  const closeEdit = () => { setEditingId(null); edit.reset(); };
  const save = (reward: Reward, body: RewardBody) => {
    // The key covers the whole request, version included: after a lost answer and a refetch, the
    // same fields at the newer version are a new request, not a reuse of the old key.
    const attempt = `edit:${reward.id}:${String(reward.version)}:${JSON.stringify(body)}`;
    edit.mutate(
      { params: { ...attempts.params(attempt), path: { rewardId: reward.id } }, body: { ...body, expectedVersion: reward.version } },
      { onSettled: attempts.settleIfAnswered(attempt), onSuccess: () => { setEditingId(null); } },
    );
  };

  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    const body = { title, cost: Number(cost), kind, ...(kind === 'screen_time' ? { minutes: Number(minutes), target } : {}) };
    const attempt = JSON.stringify(body);
    create.mutate({ params: attempts.params(attempt), body }, { onSettled: attempts.settleIfAnswered(attempt), onSuccess: () => { setTitle(''); setAdding(false); } });
  };

  return (
    <ListDetail prompt="Choose a reward to edit">
      <PageHeader
        title="Rewards"
        description="What the children can spend their points on."
        actions={
          <>
            <RouterButtonLink to="/redemptions">Chosen rewards</RouterButtonLink>
            <ButtonPrimary onClick={choose(openAdd)}>Add reward</ButtonPrimary>
          </>
        }
      />
      {rewards.isError && <Notice tone="error">{errorMessage(rewards.error)}</Notice>}
      <EditSheet
        draft={{ title, cost, minutes, kind, target }}
        open={adding}
        onClose={() => { setAdding(false); }}
        title="Add a reward"
        description="Children see it on the wall display and their iPads, with its cost."
        footer={<ButtonPrimary type="submit" form="reward-add" disabled={create.isPending}>Add reward</ButtonPrimary>}
      >
        <form id="reward-add" onSubmit={submit} className="grid gap-5" aria-label="Add a reward">
          {create.error && <Notice tone="error">{errorMessage(create.error)}</Notice>}
          <Input label="Reward" value={title} onChange={(e) => { setTitle(e.target.value); }} placeholder="Choose a game" maxLength={80} required />
          <Input label="Cost in points" type="number" inputMode="numeric" min={1} max={100000} value={cost} onChange={(e) => { setCost(e.target.value); }} required />
          <Field label="Kind" htmlFor="reward-kind">
            <select id="reward-kind" value={kind} onChange={(e) => { setKind(e.target.value === 'screen_time' ? 'screen_time' : 'item'); }}>
              <option value="item">Something to do or have</option>
              <option value="screen_time">Screen time</option>
            </select>
          </Field>
          {kind === 'screen_time' && (
            <>
              <ScreenField id="reward-screen" value={target} onChange={setTarget} />
              <Input label="Minutes" type="number" inputMode="numeric" min={1} max={1440} value={minutes} onChange={(e) => { setMinutes(e.target.value); }} required />
            </>
          )}
        </form>
      </EditSheet>
      {rewards.data?.rewards.length ? (
        <List aria-label="Rewards">
          {rewards.data.rewards.map((r) => (
            <ListRow
              key={r.id}
              muted={!r.available}
              title={r.title}
              meta={
                <>
                  {r.kind === 'screen_time' && <Tag tone="info">{`${String(r.minutes ?? 0)} min of ${r.target === 'tv' ? 'TV' : 'iPad'}`}</Tag>}{' '}
                  {[pointsLabel(r.cost), r.available ? null : 'hidden from children'].filter(Boolean).join(' · ')}
                </>
              }
              action={{ label: `Edit ${r.title}`, current: editing?.id === r.id, onClick: choose(() => { edit.reset(); setEditingId(r.id); }) }}
            />
          ))}
        </List>
      ) : (
        rewards.isSuccess && <EmptyState variant="surface" icon={Gift} title="No rewards yet" description="Add something worth saving points for." action={<ButtonPrimary onClick={choose(openAdd)}>Add reward</ButtonPrimary>} />
      )}
      <EditSheet
        open={editing !== undefined}
        key={editing?.id ?? 'new'}
        destructive={editing && <Button variant="danger" onClick={() => { setRemoving(editing); }}>Remove…</Button>}
        onClose={closeEdit}
        title={editing ? `Edit ${editing.title}` : ''}
        description="Requests already waiting in the inbox keep their cost."
        footer={<ButtonPrimary type="submit" form="reward-edit" disabled={edit.isPending}>Save</ButtonPrimary>}
      >
        {editing && (
          <RewardForm key={`${editing.id}:${String(editing.version)}`} reward={editing} onSave={(body) => { save(editing, body); }}>
            <EditError error={edit.error} />
          </RewardForm>
        )}
      </EditSheet>
      <ConfirmDialog
        open={removing !== null}
        title={removing ? `Remove ${removing.title}?` : ''}
        description="Children can't choose it any more. Requests already waiting in the inbox stay."
        confirmLabel="Remove"
        tone="danger"
        pending={archive.isPending}
        error={archive.error ? errorMessage(archive.error) : undefined}
        onCancel={() => { setRemoving(null); archive.reset(); }}
        onConfirm={() => {
          if (!removing) return;
          archive.mutate({ params: { ...idempotencyKey(), path: { rewardId: removing.id } } }, { onSuccess: () => { setRemoving(null); closeEdit(); } });
        }}
      />
    </ListDetail>
  );
}

function ScreenField({ id, value, onChange }: { id: string; value: Target; onChange: (target: Target) => void }) {
  return (
    <Field label="Screen" htmlFor={id}>
      <select id={id} value={value} onChange={(e) => { onChange(e.target.value === 'tv' ? 'tv' : 'ipad'); }}>
        <option value="ipad">iPad</option>
        <option value="tv">TV</option>
      </select>
    </Field>
  );
}

/** The edit form, started from one version of the reward (keyed by it, so a newer one starts again). */
function RewardForm({ reward, children, onSave }: { reward: Reward; children: ReactNode; onSave: (body: RewardBody) => void }) {
  const [title, setTitle] = useState(reward.title);
  const [cost, setCost] = useState(String(reward.cost));
  const [kind, setKind] = useState(reward.kind);
  const [minutes, setMinutes] = useState(String(reward.minutes ?? 20));
  const [target, setTarget] = useState<Target>(reward.target ?? 'ipad');
  const [available, setAvailable] = useState(reward.available ? 'shown' : 'hidden');
  useDraft({ title, cost, kind, minutes, target, available });
  const submit = (e: SyntheticEvent) => {
    e.preventDefault();
    onSave({ title, cost: Number(cost), kind, ...(kind === 'screen_time' ? { minutes: Number(minutes), target } : {}), available: available === 'shown' });
  };
  return (
    <form id="reward-edit" onSubmit={submit} className="grid gap-5">
      {children}
      <Input label="Reward" value={title} onChange={(e) => { setTitle(e.target.value); }} maxLength={80} required />
      <Input label="Cost in points" type="number" inputMode="numeric" min={1} max={100000} value={cost} onChange={(e) => { setCost(e.target.value); }} required />
      <Field label="Kind" htmlFor="reward-edit-kind">
        <select id="reward-edit-kind" value={kind} onChange={(e) => { setKind(e.target.value === 'screen_time' ? 'screen_time' : 'item'); }}>
          <option value="item">Something to do or have</option>
          <option value="screen_time">Screen time</option>
        </select>
      </Field>
      {kind === 'screen_time' && (
        <>
          <ScreenField id="reward-edit-screen" value={target} onChange={setTarget} />
          <Input label="Minutes" type="number" inputMode="numeric" min={1} max={1440} value={minutes} onChange={(e) => { setMinutes(e.target.value); }} required />
        </>
      )}
      <SegmentedControl
        label="Children can choose it"
        value={available}
        onChange={setAvailable}
        options={[
          { value: 'shown', label: 'Shown' },
          { value: 'hidden', label: 'Hidden' },
        ]}
      />
    </form>
  );
}
