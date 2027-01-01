import { useQueryClient } from '@tanstack/react-query';
import { useRef } from 'react';

import { $api, errorCode, meQuery, useAttempts } from '../../api/client';
import type { components } from '../../api/schema.gen';
import { useFamilyTime } from '../../offline/clock';

type S = components['schemas'];
export type Claude = S['Claude'];
export type Proposal = S['ClaudeProposal'];
export type Entry = S['ClaudeEntry'];

// The words in Consent. Independent of AI help and its terms.
export const TERMS = 1;
export const claudeKey = ['get', '/claude'] as const;
export const proposalsKey = ['get', '/claude/proposals'] as const;

export function useClaude(page: 'settings' | 'inbox') {
  return $api.useQuery('get', '/claude', {}, {
    gcTime: 0, retry: false, refetchOnWindowFocus: page === 'settings',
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
  const attempts = useAttempts();
  const sending = useRef(false);
  const answer = $api.useMutation('put', '/claude/answer', { retry: false, gcTime: 0 });

  const decide = async (yes: boolean, done?: () => void) => {
    const parent = () => cache.getQueryData(meQuery.queryKey)?.adult.id;
    const caller = parent();
    if (sending.current || !caller) return;
    sending.current = true;
    const attempt = yes ? 'yes' : 'no';
    try {
      const next = await answer.mutateAsync({ body: { yes, terms: TERMS }, params: attempts.params(attempt) });
      attempts.settle(attempt);
      // A read begun before this answer mustn't turn it back on.
      if (parent() !== caller) return;
      await cache.cancelQueries({ queryKey: claudeKey });
      if (parent() !== caller) return;
      cache.setQueriesData({ queryKey: claudeKey }, next);
      if (!next.on) cache.removeQueries({ queryKey: proposalsKey });
      done?.();
    } catch (error) {
      attempts.settleIfAnswered(attempt)(undefined, error);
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
