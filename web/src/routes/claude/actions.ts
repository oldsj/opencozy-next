import { useQueryClient } from '@tanstack/react-query';
import { useRef, useState } from 'react';

import { $api, errorCode, meQuery, useAttempts } from '../../api/client';
import { proposalsKey, type Entry, type Proposal } from './state';

type Problem = NonNullable<Entry['problem']>;
export const reasons: Record<Problem, string> = {
  slot_taken: 'There’s already a meal in that spot.',
  already_there: 'This chore is already on the list.',
  child_gone: 'This child isn’t on the list any more.',
  day_over: 'That day is over.',
};

function isProblem(code: string | undefined): code is Problem {
  return !!code && Object.hasOwn(reasons, code);
}

// One queue for the whole Inbox. A second tap, even before React paints, can't
// start another batch or put away the proposal we're still adding from.
export function useProposalActions() {
  const cache = useQueryClient();
  const attempts = useAttempts();
  const lock = useRef(false);
  const [pending, setPending] = useState<string>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  // All of it is added, so the server's next list leaves it out. It stays here, with its links, until the parent leaves.
  const [finished, setFinished] = useState<Proposal[]>([]);
  const add = $api.useMutation('post', '/claude/proposals/{proposalId}/entries/{entryId}/add', { retry: false, gcTime: 0 });
  const putAway = $api.useMutation('delete', '/claude/proposals/{proposalId}', { retry: false, gcTime: 0 });

  const send = async (proposalId: string, selected?: Entry[]) => {
    const parent = () => cache.getQueryData(meQuery.queryKey)?.adult.id;
    const caller = parent();
    if (lock.current || !caller) return;
    if (selected && selected.length > 1 && selected.some((entry) => entry.kind !== 'meal')) return;
    lock.current = true;
    try {
      for (const entry of selected ?? [undefined]) {
        if (parent() !== caller) break;
        const id = entry?.id ?? proposalId;
        const attempt = `${proposalId}:${id}`;
        setPending(id);
        setErrors((old) => ({ ...old, [id]: '' }));
        try {
          const key = attempts.params(attempt);
          if (entry) await add.mutateAsync({ params: { ...key, path: { proposalId, entryId: id } } });
          else await putAway.mutateAsync({ params: { ...key, path: { proposalId } } });
          attempts.settle(attempt);
        } catch (error) {
          attempts.settleIfAnswered(attempt)(undefined, error);
          if (parent() !== caller) break;
          const code = errorCode(error);
          // A conflict belongs to just this row. Keep going with the other meals.
          if (entry && isProblem(code)) {
            update(proposalId, id, { problem: code });
            continue;
          }
          if (!entry || code !== 'already_added') {
            const message = code === 'not_found' ? 'This suggestion is gone.' : 'Couldn’t save that. Check your connection and try again.';
            setErrors((old) => ({ ...old, [id]: message }));
            break;
          }
        }
        if (parent() !== caller) break;
        update(proposalId, id, entry ? { added: true } : undefined);
      }
    } finally {
      if (parent() === caller) {
        const path = selected?.[0]?.kind === 'meal' ? '/meals' : '/chores';
        if (selected) for (const key of [path, '/today']) void cache.invalidateQueries({ queryKey: ['get', key] });
        const whole = cache.getQueriesData<{ proposals: Proposal[] }>({ queryKey: proposalsKey })
          .flatMap(([, data]) => data?.proposals ?? []).find((p) => p.id === proposalId);
        if (whole?.entries.every((e) => e.added)) setFinished((old) => [...old.filter((p) => p.id !== proposalId), whole]);
        await cache.invalidateQueries({ queryKey: proposalsKey });
      }
      lock.current = false;
      setPending(undefined);
    }
  };

  // Only reflect definite answers. A fresh list after the batch also catches
  // changes from another parent and proposals that are no longer waiting.
  function update(proposalId: string, id: string, change: Pick<Entry, 'problem'> | { added: true } | undefined) {
    cache.setQueriesData<{ proposals: Proposal[] }>({ queryKey: proposalsKey }, (data) => {
      if (!data) return;
      return { proposals: data.proposals.flatMap((p) => {
        if (p.id !== proposalId) return [p];
        if (!change) return [];
        return [{ ...p, entries: p.entries.map((e) => e.id === id ? { ...e, ...change } : e) }];
      }) };
    });
  }

  return { pending, errors, finished, send };
}
