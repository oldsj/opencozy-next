import { useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useRef, useState } from 'react';

import { Button, List, ListRow, Section, pointsLabel } from '@app/design';

import { $api, errorCode, meQuery, useAttempts, type Child } from '../../api/client';
import { RouterButtonLink } from '../../link';
import { dayLabel } from '../calendar';
import { schedule } from '../chores';
import { slotLabels } from '../meals';
import { helpError, remember, useHelpUpdates, type Question, type Suggestion } from './state';

export function suggestionDetail(item: Omit<Suggestion, 'title'>, kids: Child[] | undefined) {
  const date = item.date && dayLabel(item.date);
  if (item.kind === 'meal') return [date, item.slot && slotLabels[item.slot]].filter(Boolean).join(' · ');
  const child = kids?.find((k) => k.id === item.childId);
  return [
    child?.name ?? (kids ? 'Child unavailable' : 'Checking name…'),
    item.points !== undefined && pointsLabel(item.points),
    date || (item.days?.length ? schedule(item.days) : 'Every day'),
  ].filter(Boolean).join(' · ');
}

export function Added({ item, name, describedBy }: { item: Pick<Suggestion, 'kind' | 'date'>; name: string; describedBy?: string }) {
  const label = <><Check size={17} aria-hidden="true" />Added</>;
  return item.kind === 'meal' && item.date
    ? <RouterButtonLink variant="quiet" to="/meals" search={{ week: item.date }} aria-label={`Added ${name}, see Meals`} aria-describedby={describedBy}>{label}</RouterButtonLink>
    : <RouterButtonLink variant="quiet" to="/chores" aria-label={`Added ${name}, see Chores`} aria-describedby={describedBy}>{label}</RouterButtonLink>;
}

export function Suggestions({ question, blocked, onBusy }: { question: Question; blocked: boolean; onBusy: (busy: boolean) => void }) {
  const cache = useQueryClient();
  const updates = useHelpUpdates();
  const attempts = useAttempts();
  const lock = useRef(false);
  const [pending, setPending] = useState<string>();
  const [errors, setErrors] = useState<Record<string, string>>({});
  const items = question.suggestions;
  const meals = items.every((s) => s.kind === 'meal');
  const children = $api.useQuery('get', '/children', {}, { enabled: !meals });
  const kids = children.data?.items;
  const available = (item: Suggestion) => item.kind === 'meal' || kids?.some((k) => !k.archived && k.id === item.childId);
  const remaining = items.filter((item) => !item.added && available(item));
  const add = $api.useMutation('post', '/help/questions/{questionId}/suggestions/{suggestionId}/add', {
    retry: false, gcTime: 0,
  });

  // Each response contains the whole question. Send in order so a slow reply cannot undo
  // a later checkmark. A taken meal only stops that row.
  const addItems = async (selected: Suggestion[]) => {
    const parent = () => cache.getQueryData(meQuery.queryKey)?.adult.id;
    const caller = parent();
    if (lock.current || blocked || !caller) return;
    lock.current = true;
    onBusy(true);
    try {
      for (const item of selected) {
        // Following an Added link should not interrupt the rest. Signing out must.
        if (parent() !== caller) break;
        setPending(item.id);
        const path = { questionId: question.id, suggestionId: item.id };
        const attempt = `${question.id}:${item.id}`;
        try {
          const reply = await add.mutateAsync({ params: { path, ...attempts.params(attempt) } });
          if (parent() !== caller) break;
          await remember(cache, reply);
          attempts.settle(attempt);
        } catch (error) {
          attempts.settleIfAnswered(attempt)(undefined, error);
          setErrors((old) => ({ ...old, [item.id]: helpError(error) }));
          const code = errorCode(error);
          if (code === 'not_on' || code === 'not_available' || code === 'not_set_up') {
            void updates.refresh();
            break;
          }
          if (!code || code === 'unauthorized') break;
        }
      }
    } finally {
      lock.current = false;
      setPending(undefined);
      onBusy(false);
      for (const path of ['/meals', '/chores', '/today', '/help/questions']) {
        void cache.invalidateQueries({ queryKey: ['get', path] });
      }
    }
  };

  return (
    <Section
      title={meals ? items.every((s) => s.slot === 'dinner') ? 'Dinners' : 'Meals' : items.every((s) => s.kind === 'chore') ? 'Chores' : 'Suggestions'}
      actions={remaining.length > 1 && <Button disabled={blocked} onClick={() => { void addItems(remaining); }}>Add all</Button>}
    >
      {children.isError && <p role="alert">{helpError(children.error)}</p>}
      <List>
        {items.map((item) => {
          const meta = suggestionDetail(item, kids);
          return (
            <ListRow
              key={item.id} title={item.title} meta={meta}
              trailing={item.added ? <Added item={item} name={item.title} /> : (
                <Button disabled={blocked || !available(item)} aria-label={`Add ${item.title}, ${meta}`} onClick={() => { void addItems([item]); }}>
                  {pending === item.id ? 'Adding…' : 'Add'}
                </Button>
              )}
            >
              {!item.added && errors[item.id] && <p role="alert" className="mt-1 text-meta text-danger-ink">{errors[item.id]}</p>}
            </ListRow>
          );
        })}
      </List>
    </Section>
  );
}
