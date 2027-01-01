import { Navigate, useNavigate } from '@tanstack/react-router';
import { useState } from 'react';

import { Button, ButtonPrimary, ChoiceGroup, ConfirmDialog, Notice, PageHeader, Panel, TwoColumns } from '@app/design';

import { APP_NAME } from '../../app-name';
import { RouterButtonLink } from '../../link';
import { oldPage, useAnswer, useClaude, useWhen, type Claude } from './state';
import { TERMS } from './terms';

const title = 'In the Claude app';

function useStatus() {
  const when = useWhen();
  return (state: Claude) => {
    if (state.on) return state.since ? `On since ${when(state.since)}` : 'On';
    if (state.yours === 'yes') return `Waiting for ${new Intl.ListFormat('en').format(state.waitsFor) || 'the other parents'}`;
    return 'Off';
  };
}

export function ClaudePanel() {
  const { data } = useClaude('settings');
  const status = useStatus();
  if (!data?.available) return null;
  return (
    <Panel className="max-w-xl wrap-anywhere" heading={title} description={status(data)}>
      <RouterButtonLink to="/claude" aria-label={data.on || data.yours === 'yes' ? undefined : 'Read and decide about the Claude app'}>
        {data.on ? 'How to connect or turn off' : data.yours === 'yes' ? 'See details' : 'Read and decide'}
      </RouterButtonLink>
    </Panel>
  );
}

export function ClaudePage() {
  const query = useClaude('settings');
  const state = query.data;
  const status = useStatus();
  const when = useWhen();
  const answer = useAnswer();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState(false);
  const decline = () => { void answer.decide(false, () => { void navigate({ to: '/household', replace: true }); }); };
  const retry = <Button disabled={query.isFetching} onClick={() => { void query.refetch(); }}>Check again</Button>;
  const failed = query.isError && <Notice tone="error" actions={retry}>Couldn’t check the latest answers. Check your connection and try again.</Notice>;
  if (!state) return failed || <p role="status">One moment…</p>;
  if (!state.available) return <Navigate to="/household" replace />;

  const outdated = state.terms !== TERMS || answer.outdated;
  const error = answer.error && !confirm && !answer.outdated && <Notice tone="error">{answer.error}</Notice>;
  const reload = outdated && (
    <Notice tone="attention" actions={<ButtonPrimary onClick={() => { window.location.reload(); }}>Reload</ButtonPrimary>}>{oldPage}</Notice>
  );
  if (!state.on && state.yours !== 'yes') {
    if (outdated) return (
      <>
        <PageHeader title={title} />
        {reload}
        {error}
        <div><Button disabled={answer.pending} onClick={decline}>Not now</Button></div>
      </>
    );
    // The question from before a no that got no answer mustn't come back with the yes.
    const accept = () => { setConfirm(false); void answer.decide(true); };
    return <Consent answer={answer} accept={accept} decline={decline} />;
  }

  const { lastAsked } = state;
  return (
    <TwoColumns keepPlace secondary={state.on ? <Connect /> : (
      <Panel heading="How to say yes">
        <p>Each parent opens Household in {APP_NAME} and chooses Read and decide under “{title}”.</p>
      </Panel>
    )}>
      <PageHeader title={title} />
      {failed}
      {reload}
      <Panel className="wrap-anywhere" heading={<span role="status">{status(state)}</span>}>
        <div className="grid justify-items-start gap-4">
          {state.on ? <>
            <p>{lastAsked ? `Last asked ${when(lastAsked.at)}, by ${lastAsked.name}’s Claude.` : 'No one’s Claude has asked in the last 30 days.'}</p>
            <Button disabled={answer.pending} onClick={() => { setConfirm(true); }}>Turn off for everybody</Button>
          </> : <>
            <p>You’ve said yes. Claude can start asking when every parent agrees.</p>
            <div className="flex flex-wrap gap-2">
              {!failed && retry}
              <Button variant="quiet" disabled={answer.pending} onClick={decline}>Take back my yes</Button>
            </div>
          </>}
          {error}
        </div>
      </Panel>
      <ConfirmDialog
        open={confirm && state.on}
        title="Turn off for everybody?"
        description="From now on Claude gets nothing, and suggestions that wait here go away. What it read before is still in your chats there. You can delete those in Claude."
        tone="danger" confirmLabel="Turn off" cancelLabel="Keep on" pending={answer.pending} error={answer.error}
        onCancel={() => { if (!answer.pending) { setConfirm(false); answer.reset(); } }}
        onConfirm={decline}
      />
    </TwoColumns>
  );
}

function Consent({ answer, accept, decline }: { answer: ReturnType<typeof useAnswer>; accept: () => void; decline: () => void }) {
  return (
    <TwoColumns keepPlace secondary={
      <Panel className="grid gap-4 wrap-anywhere">
        <p><strong>Who gets it.</strong> Anthropic, the company that makes Claude, in the Claude account of the parent who asks. {APP_NAME} answers whenever that Claude asks, also while this app is closed. How long Anthropic keeps a chat, and whether it may use it to train its models, depends on that account. You choose in Claude, under Settings, then Privacy.</p>
        <p><strong>Who pays.</strong> It costs nothing here. You use the Claude plan that you have.</p>
        <p className="text-muted-foreground"><em>Every parent here has to say yes. Any of you can turn it off for everybody, in Household.</em></p>
        <p>{APP_NAME} works fully without it.</p>
        {answer.error && <Notice tone="error">{answer.error}</Notice>}
        <ChoiceGroup
          label={title} busy={answer.pending}
          choices={[{ value: 'no', label: 'Not now' }, { value: 'yes', label: 'Turn on' }]}
          onChoose={(choice) => { if (choice === 'yes') accept(); else decline(); }}
        />
      </Panel>
    }>
      <PageHeader className="wrap-anywhere" title={`Use ${APP_NAME} in your Claude app?`} />
      <Panel className="grid gap-4 wrap-anywhere">
        <p><strong>What it does.</strong> In the Claude app you can ask about what is in {APP_NAME}, and have Claude suggest meals and chores. A suggestion waits in your Inbox until a parent adds it. Claude can be wrong.</p>
        <p><strong>What it reads.</strong> What a question needs: your children’s first names, their chores and routines and what is done, points and rewards, their iPad and TV time with the allowed hours, the meals with their notes, and the family calendar’s titles, times and who an event is for, all as you typed them. Also what became of suggestions, those from another parent’s Claude too. Never a calendar that you keep off the wall display, never a place, a guest or a note of an event, never your email address, and nothing about your house.</p>
      </Panel>
    </TwoColumns>
  );
}

function Connect() {
  const address = `https://${window.location.host}/mcp`;
  const [copied, setCopied] = useState<boolean>();
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(address);
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <Panel heading="Connect your Claude" className="wrap-anywhere">
      <ol className="grid list-decimal gap-3 pl-5 marker:font-bold">
        <li>On a computer, open Claude and go to <strong>Customize</strong>, then <strong>Connectors</strong>.</li>
        <li>Choose <strong>Add</strong>, then <strong>Add custom connector</strong>.</li>
        <li>
          Paste this address:
          <div className="mt-2 flex flex-wrap items-center gap-2">
            <span className="select-all font-bold">{address}</span>
            <Button aria-live="polite" onClick={() => { void copy(); }}>{copied ? 'Copied' : 'Copy'}</Button>
          </div>
          {copied === false && <p role="alert" className="text-meta text-danger-ink">Couldn’t copy. Select the address and copy it yourself.</p>}
        </li>
        <li>Sign in the same way as you do here.</li>
      </ol>
      <p className="mt-4 text-meta text-muted-foreground">After that it’s in Claude on your phone too. Each parent connects their own.</p>
    </Panel>
  );
}
