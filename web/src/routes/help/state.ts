import { useQueryClient, type QueryClient } from '@tanstack/react-query';

import { $api, errorCode, errorMessage, useAttempts } from '../../api/client';
import type { components } from '../../api/schema.gen';
import { APP_NAME } from '../../app-name';
import { retentionWarning, TERMS } from './terms';

type S = components['schemas'];
export type Help = S['Help'];
export type Setup = S['HelpSetup'];
export type Question = S['HelpQuestion'];
export type Suggestion = S['HelpSuggestion'];

export const services: Record<S['HelpService'], string> = {
  anthropic: 'Claude (Anthropic)',
  openai: 'OpenAI, the maker of ChatGPT',
  compatible: 'Another service',
};

export const questionsKey = ['get', '/help/questions'] as const;
const helpKey = ['get', '/help'] as const;

// A reply can arrive after leaving, forgetting the questions or signing out. Never recreate
// a discarded history. Cancel an older read before writing a newer server answer.
export async function remember(cache: QueryClient, reply: Question) {
  await cache.cancelQueries({ queryKey: questionsKey });
  cache.setQueriesData<{ questions: Question[] }>({ queryKey: questionsKey }, (data) => {
    if (!data) return;
    const questions = data.questions.slice();
    const index = questions.findIndex((q) => q.id === reply.id);
    if (index < 0) questions.push(reply);
    else questions[index] = reply;
    return { questions };
  });
}

// Only the adult shell polls. A parent waiting on this page sees the last yes arrive.
export function useHelp(poll?: 'shell' | 'waiting') {
  return $api.useQuery('get', '/help', {}, {
    retry: false, staleTime: 15_000, refetchOnWindowFocus: true,
    refetchInterval: poll ? ({ state: { data } }) => {
      if (!data?.available) return false;
      return poll === 'waiting' && !data.on && data.yours === 'yes' ? 2500 : 45_000;
    } : false,
  });
}

export function offerHelp(help: Help | undefined) {
  return !!help?.available && !!help.setup && !help.on && (help.yours === undefined || help.yours === 'old');
}

export function status(help: Help) {
  if (!help.setup) return 'Off · Choose a service to get started.';
  if (help.on) return `On · ${services[help.setup.service]}`;
  if (help.yours === 'yes') return `Waiting for ${new Intl.ListFormat('en').format(help.waitsFor) || 'the other parents'}`;
  if (help.yours === 'old') return 'Off · The setup or terms changed.';
  return help.yours === 'no' ? 'Off · You chose not to use it.' : 'Off · Ready for your answer.';
}

export function useHelpUpdates() {
  const cache = useQueryClient();
  return {
    refresh: () => cache.invalidateQueries({ queryKey: helpKey }),
    replace: async (help: Help) => {
      await cache.cancelQueries({ queryKey: helpKey });
      cache.setQueriesData({ queryKey: helpKey }, help);
      if (!help.on) cache.removeQueries({ queryKey: questionsKey });
    },
  };
}

export function useAnswerHelp() {
  const updates = useHelpUpdates();
  const attempts = useAttempts();
  const answer = $api.useMutation('put', '/help/answer', {
    onSuccess: updates.replace,
    onError: updates.refresh,
  });
  const decide = (help: Help, yes: boolean, done: (response: Help) => void = () => undefined) => {
    if (!help.setup || answer.isPending) return;
    // The words that this page showed, which aren't always those that the server counts now.
    const body = { yes, terms: TERMS, service: help.setup.service, version: help.setup.version };
    const attempt = JSON.stringify(body);
    answer.mutate({ params: attempts.params(attempt), body }, { onSuccess: done, onSettled: attempts.settleIfAnswered(attempt) });
  };
  return { ...answer, decide };
}

const problems: Record<S['HelpProblem'], string> = {
  bad_key: 'The key doesn’t work any more. Replace it in AI help settings.',
  no_credit: 'The service has run out of credit or reached its limit. Check the account with the service.',
  busy: 'The service is busy or unavailable. Try again in a few minutes.',
  wont_answer: 'The service declined this question. Try asking in a different way.',
  our_mistake: 'The service couldn’t take this question. Check the model in AI help settings or try again later.',
  unfinished: 'The answer didn’t come through in full. Try a shorter question.',
};
export function failure(problem: Question['problem']) {
  return problems[problem ?? 'unfinished'];
}

const errors: Record<string, string> = {
  ...problems,
  not_available: `AI help is unavailable. You can keep using the rest of ${APP_NAME}.`,
  bad_key: 'The service didn’t accept the key. Check it or make a new one at the service.',
  key_needed: 'Enter a key for this service and address.',
  zero_retention_needed: retentionWarning,
  no_such_model: 'Check the model name against the list at the service.',
  service_unreachable: 'We couldn’t reach the service. Check the address or try again later.',
  not_included: 'This household needs a key of its own. Choose your own key.',
  other_terms: 'The setup or terms changed. Read the new details before you decide.',
  version_conflict: 'Another parent changed the setup. Check the latest settings before saving.',
  not_on: 'AI help is off. Every parent has to agree in Household first.',
  not_set_up: 'Set up AI help in Household first.',
  one_at_a_time: 'Wait for your last answer before asking another question.',
  enough_today: 'That’s all for today. You can ask again tomorrow.',
  enough_this_month: 'You’ve reached the family limit. Check it in Household or ask again next month.',
  slot_taken: 'A meal is already planned here. You can change it in Meals.',
  already_added: 'Already added. Check the plan before making a change.',
  not_found: 'This suggestion is gone. Ask again for a new one.',
};
export function helpError(error: unknown) {
  return errors[errorCode(error) ?? ''] ?? errorMessage(error);
}
