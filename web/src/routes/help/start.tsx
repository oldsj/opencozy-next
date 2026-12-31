import { useEffect } from 'react';
import { Navigate, useNavigate } from '@tanstack/react-router';

import { Button, ButtonPrimary, ChoiceGroup, Notice, PageHeader, Panel } from '@app/design';

import { APP_NAME } from '../../app-name';
import { RouterButtonLink } from '../../link';
import { helpError, status, useAnswerHelp, useHelp, type Help } from './state';
import { recipient, TERMS } from './terms';

export function HelpPanel() {
  const { data: help } = useHelp();
  if (!help?.available) return null;
  return (
    <Panel className="max-w-xl" heading="AI help" description={status(help)}>
      <div className="flex flex-wrap gap-2">
        {help.setup && !help.on && help.yours !== 'yes' && <RouterButtonLink to="/help/start">Read and decide</RouterButtonLink>}
        <RouterButtonLink to="/help/setup">{help.setup ? 'AI help settings' : 'Set up AI help'}</RouterButtonLink>
      </div>
    </Panel>
  );
}

// A phone keyboard can shrink just the visible viewport, leaving the page layout unchanged.
function useKeyboard() {
  useEffect(() => {
    const viewport = window.visualViewport;
    const reveal = () => {
      const input = document.activeElement;
      if (!viewport || !(input instanceof HTMLInputElement)) return;
      const rect = input.getBoundingClientRect();
      if (rect.bottom > viewport.height + viewport.offsetTop || rect.top < viewport.offsetTop) {
        input.scrollIntoView({ block: 'start' });
      }
    };
    viewport?.addEventListener('resize', reveal);
    return () => { viewport?.removeEventListener('resize', reveal); };
  }, []);
}

// Direct links obey the same availability gate as the navigation.
export function HelpGate({ children }: { children: (help: Help) => React.ReactNode }) {
  useKeyboard();
  const query = useHelp();
  if (!query.data && query.isError) return <Notice tone="error" actions={<Button onClick={() => { void query.refetch(); }}>Try again</Button>}>{helpError(query.error)}</Notice>;
  if (!query.data) return <p role="status">One moment…</p>;
  return query.data.available ? children(query.data) : <Navigate to="/" replace />;
}

export function StartHelp({ help }: { help: Help }) {
  const answer = useAnswerHelp();
  const navigate = useNavigate();
  const { setup } = help;
  if (!setup) return <Navigate to="/help/setup" replace />;
  if (help.on) return <Navigate to="/help" replace />;
  if (help.yours === 'yes') return (
    <>
      <PageHeader title="AI help" />
      <Panel heading={status(help)} description="You’ve said yes. AI help will appear in the Family menu when every parent agrees.">
        <div className="flex flex-wrap gap-2">
          <RouterButtonLink to="/">Overview</RouterButtonLink>
          <RouterButtonLink to="/help/setup" variant="quiet">AI help settings</RouterButtonLink>
        </div>
      </Panel>
    </>
  );

  const notNow = () => { answer.decide(help, false, () => { void navigate({ to: '/', replace: true }); }); };
  if (help.terms !== TERMS) return (
    <>
      <PageHeader title="AI help" />
      <Notice tone="attention" actions={<>
        <ButtonPrimary onClick={() => { window.location.reload(); }}>Reload</ButtonPrimary>
        <Button disabled={answer.isPending} onClick={notNow}>Not now</Button>
      </>}>This page is old. Reload it to read what counts now.</Notice>
      {answer.error && <Notice tone="error">{helpError(answer.error)}</Notice>}
    </>
  );

  const who = recipient(setup);
  return (
    <>
      <PageHeader title="Ask about your family’s day?" />
      <Panel>
        <div className="grid gap-4">
          <p><strong>What it does.</strong> An AI service answers your questions from what is in {APP_NAME}. It can suggest meals and chores. Nothing changes until you tap. It can be wrong.</p>
          <p><strong>What it reads.</strong> Only when you ask, and only the parts that the question needs: your children’s first names, their chores and routines and what is done, points and rewards, the meals with their notes, and the family calendar’s titles, times and who an event is for, all as you typed them. Your last three questions and their answers go along. Never a calendar that you keep off the wall display, never screen time, a place, a guest or a note of an event, and never your email address.</p>
          <p>
            <strong>Who gets it.</strong> {who.text}
            {who.link && <a className="flex min-h-11 w-fit items-center text-meta" href={who.link} target="_blank" rel="noopener noreferrer">Their own words</a>}
          </p>
          <p><strong>Who pays.</strong> {setup.pays === 'own' ? `You, with your own key. It stops after ${String(setup.questionsAMonth)} questions a month, or the limit you set.` : 'It is included.'}</p>
          <p className="text-muted-foreground"><em>Every parent here has to say yes. Any of you can turn it off for everybody, in Household.</em></p>
          <p>{APP_NAME} works fully without it.</p>
          {answer.error && <Notice tone="error">{helpError(answer.error)}</Notice>}
          <ChoiceGroup
            label="AI help"
            choices={[{ value: 'no', label: 'Not now' }, { value: 'yes', label: 'Turn on' }]}
            busy={answer.isPending}
            onChoose={(choice) => {
              if (choice === 'no') notNow();
              else answer.decide(help, true);
            }}
          />
        </div>
      </Panel>
    </>
  );
}
