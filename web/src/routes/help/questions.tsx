import { useQueryClient } from '@tanstack/react-query';
import { CalendarDays, ClipboardCheck, Coins, Utensils } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { Button, ButtonPrimary, ConfirmDialog, Field, Input, List, ListRow, Notice, PageHeader, Panel, Section, TwoColumns } from '@app/design';

import { $api, idempotencyKey, useAttempts } from '../../api/client';
import { useChanged } from '../../edits';
import { RouterButtonLink } from '../../link';
import { useFamilyTime } from '../../offline/clock';
import { failure, helpError, questionsKey, remember, services, useHelpUpdates, type Question } from './state';
import { Suggestions } from './suggestions';

const prompts = [
  { text: 'What’s on tomorrow?', icon: CalendarDays },
  { text: 'Plan dinners for next week', icon: Utensils },
  { text: 'Suggest chores for Saturday', icon: ClipboardCheck },
  { text: 'How many points does everyone have?', icon: Coins },
];

const parts = { calendar: 'calendar', meals: 'meals', day: 'chores and routines', points: 'points and rewards' };

function Waiting({ text }: { text: string }) {
  const [slow, setSlow] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => { setSlow(true); }, 10_000);
    return () => { clearTimeout(timer); };
  }, []);
  const label = /dinner|meal/i.test(text) ? 'Looking at meals…'
    : /chore|routine/i.test(text) ? 'Looking at chores…'
    : /point/i.test(text) ? 'Looking at points…'
    : /tomorrow|calendar|week/i.test(text) ? 'Looking at the calendar…' : 'Working on your question…';
  return <p className="text-muted-foreground">{slow ? 'Still working on it. This can take a minute. You can come back for the answer.' : label}</p>;
}

export function Reply({ question }: { question: Question }) {
  const { text, state, answer, problem, service, lookedAt } = question;
  return (
    <Panel as="article" heading={text}>
      {state === 'asked' ? <Waiting text={text} />
        : state === 'failed' || !answer ? (
          <Notice tone="attention" actions={(problem === 'bad_key' || problem === 'our_mistake') && <RouterButtonLink to="/help/setup">AI help settings</RouterButtonLink>}>
            {failure(problem)}
          </Notice>
        ) : <p dir="auto" className="whitespace-pre-wrap wrap-anywhere">{answer}</p>}
      {state !== 'asked' && (
        <p className="mt-4 border-t border-border pt-3 text-meta text-muted-foreground">
          {[service && services[service], lookedAt.length ? `Looked at: ${lookedAt.map((part) => parts[part]).join(', ')}` : null].filter(Boolean).join(' · ')}
        </p>
      )}
    </Panel>
  );
}

export function Questions() {
  const cache = useQueryClient();
  const updates = useHelpUpdates();
  const attempts = useAttempts();
  const asking = useRef(false);
  const top = useRef<HTMLFormElement>(null);
  const [draft, setDraft] = useState('');
  const [selected, setSelected] = useState<string>();
  const [adding, setAdding] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const time = useFamilyTime({ weekday: 'short', hour: 'numeric', minute: '2-digit' });
  useChanged(!!draft.trim());

  const history = $api.useQuery('get', '/help/questions', {}, {
    gcTime: 0, refetchOnWindowFocus: true,
    refetchInterval: ({ state: { data } }) => data?.questions.some((q) => q.state === 'asked') ? 2000 : 60_000,
  });
  const refresh = () => cache.invalidateQueries({ queryKey: questionsKey });
  const ask = $api.useMutation('post', '/help/questions', {
    retry: false, gcTime: 0,
    onSettled: () => { void updates.refresh(); },
  });
  const forget = $api.useMutation('delete', '/help/questions', {
    onSuccess: async () => {
      await cache.cancelQueries({ queryKey: questionsKey });
      cache.setQueriesData({ queryKey: questionsKey }, { questions: [] });
    },
  });

  const questions = history.data?.questions ?? [];
  const current = questions.find((q) => q.id === selected) ?? questions.at(-1);
  const busy = ask.isPending || questions.some((q) => q.state === 'asked') || adding || forget.isPending;
  const send = (value: string) => {
    const text = value.trim();
    if (!text || asking.current || busy || !history.data) return;
    asking.current = true;
    setSelected(undefined);
    setDraft('');
    top.current?.scrollIntoView({ block: 'nearest' });
    ask.mutate({ params: attempts.params(text), body: { text } }, {
      onSuccess: (reply) => { void remember(cache, reply); },
      onError: () => { setDraft(text); void refresh(); },
      onSettled: (data, error) => {
        attempts.settleIfAnswered(text)(data, error);
        asking.current = false;
      },
    });
  };

  const suggestions = !ask.isPending && current?.suggestions.length ? (
    <Suggestions key={current.id} question={current} blocked={busy} onBusy={setAdding} />
  ) : null;
  const examples = (
    <Section title="Try asking">
      <List>
        {prompts.map(({ text, icon: Icon }) => (
          <ListRow key={text} leading={<Icon aria-hidden="true" size={20} className="text-primary" />} title={text}
            action={{ label: text, onClick: () => { send(text); } }} />
        ))}
      </List>
    </Section>
  );

  return (
    <TwoColumns secondary={
      <>
        {suggestions}
        {history.data && !draft.trim() && !busy && examples}
      </>
    }>
      <PageHeader title="AI help" description="Answers can be wrong. Check before you add anything." />
      <form ref={top} className="flex flex-wrap items-end gap-2" onSubmit={(event) => { event.preventDefault(); send(draft); }}>
        <div className="min-w-0 flex-1 basis-40">
          <Input label="Your question" placeholder="Ask about the day" maxLength={500} autoComplete="off" enterKeyHint="send"
            value={draft} readOnly={ask.isPending} onChange={(event) => { setDraft(event.target.value); }} />
        </div>
        <ButtonPrimary type="submit" disabled={!draft.trim() || !history.data || busy}>Ask</ButtonPrimary>
      </form>
      {history.isError && <Notice tone="error" actions={<Button onClick={() => { void history.refetch(); }}>Try again</Button>}>{helpError(history.error)}</Notice>}
      {ask.error && <Notice tone="error">{helpError(ask.error)}</Notice>}
      <div className="empty:hidden" aria-live="polite" aria-atomic="true">
        {history.isLoading ? <p>Looking for your questions…</p>
          : ask.isPending ? <Panel heading={ask.variables.body.text}><Waiting text={ask.variables.body.text} /></Panel>
          : current && <Reply key={current.id} question={current} />}
      </div>
      {questions.length > 1 && (
        <FieldHistory questions={questions} selected={current?.id} busy={busy} time={time} choose={setSelected} />
      )}
      <div className="text-meta text-muted-foreground">
        <p>Only you see your questions. They’re deleted after 24 hours.</p>
        {questions.length > 0 && <Button variant="quiet" disabled={busy} onClick={() => { setConfirm(true); }}>Forget these questions</Button>}
      </div>
      <ConfirmDialog
        open={confirm} title="Forget these questions?" description="Your questions and answers will be deleted now. Meals and chores you added stay."
        tone="danger" confirmLabel="Forget" pending={forget.isPending} error={forget.error ? helpError(forget.error) : undefined}
        onCancel={() => { setConfirm(false); forget.reset(); }}
        onConfirm={() => {
          forget.mutate({ params: idempotencyKey() }, { onSuccess: () => { ask.reset(); setSelected(undefined); setConfirm(false); } });
        }}
      />
    </TwoColumns>
  );
}

function FieldHistory({ questions, selected, busy, time, choose }: {
  questions: Question[]; selected: string | undefined; busy: boolean; time: (at: string) => string; choose: (id: string) => void;
}) {
  return (
    <Field label="Your questions" htmlFor="help-history">
      <select id="help-history" value={selected} disabled={busy} onChange={(event) => { choose(event.target.value); }}>
        {questions.toReversed().map((q) => <option key={q.id} value={q.id}>{time(q.at)} · {q.text}</option>)}
      </select>
    </Field>
  );
}
