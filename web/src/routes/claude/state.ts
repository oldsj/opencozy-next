import { useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';

import { $api, errorCode, idempotencyKey, meQuery } from '../../api/client';
import type { components } from '../../api/schema.gen';
import { useFamilyTime } from '../../offline/clock';
import { TERMS } from './terms';

type S = components['schemas'];
export type Claude = S['Claude'];
export type Proposal = S['ClaudeProposal'];
export type Entry = S['ClaudeEntry'];

export const claudeKey = ['get', '/claude'] as const;
export const proposalsKey = ['get', '/claude/proposals'] as const;

export function useClaude(page: 'settings' | 'inbox') {
  return $api.useQuery('get', '/claude', {}, {
    gcTime: 0, retry: false, refetchOnWindowFocus: page === 'settings',
    // While it waits for the other parents.
    refetchInterval: ({ state: { data } }) => page === 'settings' && data?.yours === 'yes' && !data.on && 60_000,
  });
}

export function useWhen(today = 'today') {
  const date = useFamilyTime({ dateStyle: 'medium' });
  const time = useFamilyTime();
  return (at: string) => {
    const day = date(at);
    return `${day === date(new Date().toISOString()) ? today : day} at ${time(at)}`;
  };
}

export const oldPage = 'This page is old. Reload it to read what counts now.';

export function useAnswer() {
  const cache = useQueryClient();
  const sending = useRef(false);
  const answer = $api.useMutation('put', '/claude/answer', { retry: false, gcTime: 0 });

  const decide = async (yes: boolean, done?: () => void) => {
    const parent = () => cache.getQueryData(meQuery.queryKey)?.adult.id;
    const caller = parent();
    if (sending.current || !caller) return;
    sending.current = true;
    try {
      // A new key for every tap, also after one that got no answer. The same answer twice does no harm, but to an old key the
      // server only repeats what it said then: a no would change nothing, if there was a yes in between.
      const next = await answer.mutateAsync({ body: { yes, terms: TERMS }, params: idempotencyKey() });
      // A read begun before this answer mustn't turn it back on.
      if (parent() !== caller) return;
      await cache.cancelQueries({ queryKey: claudeKey });
      if (parent() !== caller) return;
      cache.setQueriesData({ queryKey: claudeKey }, next);
      if (!next.on) cache.removeQueries({ queryKey: proposalsKey });
      done?.();
    } catch {
      if (parent() === caller) void cache.invalidateQueries({ queryKey: claudeKey });
    } finally {
      sending.current = false;
    }
  };
  return {
    decide, pending: answer.isPending, reset: answer.reset,
    outdated: errorCode(answer.error) === 'other_terms',
    error: answer.error && 'Couldn’t save your answer. Check your connection and try again.',
  };
}
