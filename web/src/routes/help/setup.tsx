import { useNavigate } from '@tanstack/react-router';
import { createContext, useContext, useState, type SyntheticEvent } from 'react';

import { Button, ButtonPrimary, Checkbox, ConfirmDialog, Field, Input, Notice, PageHeader, Panel, TwoColumns } from '@app/design';

import { $api, errorCode, idempotencyKey } from '../../api/client';
import { APP_NAME } from '../../app-name';
import { useDraft } from '../../edits';
import { RouterButtonLink } from '../../link';
import { useReauth } from '../reauth';
import { helpError, status, useAnswerHelp, useHelpUpdates, type Help, type Setup } from './state';
import { addressProblem, googleWarning, retentionWarning } from './terms';

// The click-through never takes a real key.
export const PretendHelp = createContext(false);
const defaultModel = (service: Setup['service']) => service === 'anthropic' ? 'claude-opus-5-6' : '';
const mostQuestions = { own: 2000, included: 200 };
const usd = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });

export function SetupHelp({ help }: { help: Help }) {
  const { setup } = help;
  const updates = useHelpUpdates();
  const navigate = useNavigate();
  const reauth = useReauth();
  const [saved, setSaved] = useState(false);
  const [problem, setProblem] = useState('');
  const save = $api.useMutation('put', '/help/setup', {
    gcTime: 0, retry: false,
    onSuccess: updates.replace,
    onError: (error) => {
      if (errorCode(error) === 'version_conflict') void updates.refresh();
      if (reauth.needsSignIn(error)) reauth.ask(error);
      else setProblem(helpError(error));
    },
  });

  const submit = (body: Setup) => {
    setProblem('');
    setSaved(false);
    reauth.first(() => {
      save.mutate({ params: idempotencyKey(), body }, {
        onSuccess: (next) => {
          if (!next.yours || next.yours === 'old') void navigate({ to: '/help/start', ignoreBlocker: true });
          else setSaved(true);
        },
        // Drop the mutation variables, including the key, as soon as the request ends.
        onSettled: () => { save.reset(); },
      });
    });
  };

  return (
    <TwoColumns secondary={
      <>
        <Panel heading="This month">
          <p className="tabular-nums">
            {help.usedThisMonth}{setup && ` of ${String(setup.questionsAMonth)}`} questions for the family
            {help.centsThisMonth !== undefined && ` · At least ${usd.format(help.centsThisMonth / 100)}`}
          </p>
          {setup && <div className="mt-3">
            {help.on ? <RouterButtonLink to="/help">Ask a question</RouterButtonLink>
              : help.yours !== 'yes' && <RouterButtonLink to="/help/start">Read and decide</RouterButtonLink>}
          </div>}
        </Panel>
        {setup && <StopHelp help={help} busy={save.isPending} />}
      </>
    }>
      <PageHeader title="AI help" description={status(help)} />
      {problem && <Notice tone="error">{problem}</Notice>}
      {saved && <Notice tone="success">Saved.</Notice>}
      {reauth.recentAtOpen
        ? <SetupForm key={setup?.version ?? 0} help={help} busy={save.isPending} onSave={submit} onEdit={() => { setSaved(false); }} />
        : <Panel heading="Service and key" description="Sign in again to change who answers or how much your family can use.">
            <Button onClick={() => { reauth.first(() => { void updates.refresh(); }); }}>Sign in again</Button>
          </Panel>}
      {reauth.dialog}
    </TwoColumns>
  );
}

function SetupForm({ help, busy, onSave, onEdit }: { help: Help; busy: boolean; onSave: (body: Setup) => void; onEdit: () => void }) {
  // Keep the version that opened this form. A changed setup gets a fresh form.
  const { setup } = help;
  const pretend = useContext(PretendHelp);
  const [service, setService] = useState<Setup['service']>(setup?.service ?? 'anthropic');
  const [model, setModel] = useState(setup?.model ?? defaultModel(service));
  const [pays, setPays] = useState<Setup['pays']>(setup?.pays ?? 'own');
  const [limit, setLimit] = useState(String(setup?.questionsAMonth ?? 300));
  const [address, setAddress] = useState('');
  const [key, setKey] = useState('');
  const [zeroRetention, setRetention] = useState(false);
  const [showErrors, setShowErrors] = useState(false);
  useDraft({ service, model, pays, address, limit, zeroRetention, hasKey: !!key });

  const custom = service === 'compatible';
  const addressError = custom && addressProblem(address);
  const most = mostQuestions[pays];
  const needsRetention = service === 'openai' && !zeroRetention;
  const canKeep = setup?.service === service && setup.pays === 'own' && (!custom || address === '' || URL.parse(address)?.host === setup.host);
  const submit = (event: SyntheticEvent) => {
    event.preventDefault();
    if (busy) return;
    if (needsRetention || addressError) {
      setShowErrors(true);
      const field = document.getElementById(needsRetention ? 'help-retention' : 'help-address');
      field?.focus();
      field?.scrollIntoView({ block: 'start' });
      return;
    }
    onSave({
      service, model: model.trim(), pays, questionsAMonth: Number(limit), expectedVersion: setup?.version ?? 0,
      ...(custom ? { address: address.trim() } : {}),
      ...(service === 'openai' ? { zeroRetention } : {}),
      ...(pays === 'own' && key ? { key } : {}),
    });
    setKey('');
  };

  return (
    <Panel>
      <form autoComplete="off" onSubmit={submit} onChange={onEdit}>
        <fieldset disabled={busy} className="grid min-w-0 grid-cols-1 gap-4">
          <Field label="Service" htmlFor="help-service" hint={service === 'anthropic' ? 'Anthropic makes Claude.' : service === 'openai' ? 'OpenAI makes ChatGPT.' : undefined}>
            <select id="help-service" value={service} onChange={(event) => {
              const value = event.target.value as Setup['service'];
              setService(value);
              setModel(value === setup?.service ? setup.model : defaultModel(value));
              setAddress('');
              setKey('');
              setRetention(false);
              setShowErrors(false);
            }}>
              <option value="anthropic">Claude</option>
              <option value="openai">OpenAI</option>
              <option value="compatible">Another service</option>
            </select>
          </Field>
          {custom && <Input
            id="help-address" type="url" label="Service address" required pattern="https://.+" maxLength={300}
            value={address} onChange={(event) => { setAddress(event.target.value); setKey(''); }}
            placeholder="https://service.example.test/v1" autoCapitalize="none" spellCheck={false}
            error={showErrors && addressError}
            hint={<>{setup?.host && <>Currently {setup.host}. Enter the full address again to save. </>}{googleWarning} For OpenAI, choose OpenAI above.</>}
          />}
          {(help.included || setup?.pays === 'included') && <Field label="Who pays" htmlFor="help-pays">
            <select id="help-pays" value={pays} onChange={(event) => {
              const value = event.target.value as Setup['pays'];
              setPays(value);
              if (Number(limit) > mostQuestions[value]) setLimit(String(mostQuestions[value]));
              setKey('');
              setRetention(false);
            }}>
              <option value="own">Our own key</option>
              <option value="included">Included</option>
            </select>
          </Field>}
          {service === 'openai' && <div>
            <Checkbox
              id="help-retention" label="OpenAI approved zero data retention for this account."
              hint={<>
                {showErrors && needsRetention && <span id="retention-error" role="alert" className="block font-bold text-danger-ink">{retentionWarning}</span>}
                OpenAI asks for this before it gets data about children under 13. Most accounts don’t have it. Without it, choose Claude.
              </>}
              checked={zeroRetention} onChange={(event) => { setRetention(event.target.checked); }}
              aria-invalid={showErrors && needsRetention} aria-describedby={showErrors && needsRetention ? 'retention-error' : undefined}
            />
            <a className="flex min-h-11 w-fit items-center text-meta" href="https://developers.openai.com/api/docs/guides/safety-checks/under-18-api-guidance" target="_blank" rel="noopener noreferrer">OpenAI’s rule</a>
          </div>}
          {pays === 'own' && <Input
            label={canKeep && setup.keyEnding ? `Key · ends in ${setup.keyEnding}` : 'Key'}
            type="password" autoComplete="off" data-1p-ignore="true" data-lpignore="true" data-bwignore="true"
            autoCapitalize="none" spellCheck={false} minLength={8} maxLength={400}
            readOnly={pretend} required={!pretend && !canKeep} value={key} onChange={(event) => { setKey(event.target.value); }}
            placeholder={pretend ? 'Pretend key' : canKeep ? 'Leave empty to keep it' : 'Paste your key'}
            hint={`Make a key just for ${APP_NAME} and give it a monthly spending limit at the service.`}
          />}
          <Input label="Model name" required maxLength={100} autoCapitalize="none" spellCheck={false}
            value={model} onChange={(event) => { setModel(event.target.value); }} hint="Use the name the service gives it." />
          <Input label="Questions a month" type="number" inputMode="numeric" min={1} max={most} required
            value={limit} onChange={(event) => { setLimit(event.target.value); }} hint={`For the whole family, from 1 to ${most.toLocaleString('en-US')}.`} />
          {setup && (setup.service !== service || setup.pays !== pays || custom) && (
            <Notice tone="attention">Changing the service, its address or who pays turns AI help off, forgets past questions and asks every parent again.</Notice>
          )}
          <div><ButtonPrimary type="submit" formNoValidate={needsRetention || !!addressError}>{busy ? 'Checking…' : setup ? 'Save' : 'Save and continue'}</ButtonPrimary></div>
        </fieldset>
      </form>
    </Panel>
  );
}

function StopHelp({ help, busy }: { help: Help; busy: boolean }) {
  const [action, setAction] = useState<'off' | 'remove'>();
  const answer = useAnswerHelp();
  const updates = useHelpUpdates();
  const remove = $api.useMutation('delete', '/help/setup', { onSuccess: updates.refresh });
  const off = action === 'off';
  const offText = 'Turning it off deletes your questions and answers. The setup, other parents’ conversations and anything you added stay.';
  const ownKey = help.setup?.pays === 'own';
  const removeLabel = ownKey ? 'Remove the key' : 'Remove setup';
  const removeText = `Removing the setup turns off AI help and deletes any saved key, every parent’s consent and all conversations. Meals and chores you added stay.${ownKey ? ' Backups hold the key, sealed, for up to 30 days, so delete it at the service too.' : ''}`;
  const pending = remove.isPending || answer.isPending;
  const close = () => { setAction(undefined); remove.reset(); answer.reset(); };

  return (
    <Panel heading="For everybody">
      <div className="grid justify-items-start gap-3">
        {help.yours === 'yes' && <>
          <p>{offText}</p>
          <Button disabled={busy} onClick={() => { setAction('off'); }}>Turn off for everybody</Button>
        </>}
        <p>{removeText}</p>
        <Button variant="danger" disabled={busy} onClick={() => { setAction('remove'); }}>{removeLabel}</Button>
      </div>
      <ConfirmDialog
        open={!!action} title={off ? 'Turn off for everybody?' : `${removeLabel}?`} tone="danger"
        description={off ? offText : removeText} confirmLabel={off ? 'Turn off' : removeLabel}
        pending={pending} error={answer.error || remove.error ? helpError(answer.error ?? remove.error) : undefined}
        onCancel={() => { if (!pending) close(); }}
        onConfirm={() => {
          if (off) answer.decide(help, false, close);
          else remove.mutate({ params: idempotencyKey() }, { onSuccess: close });
        }}
      />
    </Panel>
  );
}
