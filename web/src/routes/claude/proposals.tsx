import { useId } from 'react';

import { Button, List, ListRow, Notice, Section } from '@app/design';

import { $api, type Child } from '../../api/client';
import { useFamilyTime } from '../../offline/clock';
import { dayLabel } from '../calendar';
import { Added, suggestionDetail } from '../help/suggestions';
import { slotLabels, slots } from '../meals';
import { reasons, useProposalActions } from './actions';
import { useClaude, useWhen, type Entry, type Proposal } from './state';

// These reads live only as long as the parent has the Inbox open.
export function useProposals() {
  const state = useClaude('inbox');
  const on = !!state.data?.available && state.data.on;
  const list = $api.useQuery('get', '/claude/proposals', {}, {
    enabled: on, retry: false, gcTime: 0, refetchOnWindowFocus: true, refetchInterval: 60_000,
  });
  const actions = useProposalActions();
  const proposals = on ? list.data?.proposals ?? [] : [];
  const finished = on ? actions.finished.filter((f) => !proposals.some((p) => p.id === f.id)) : [];
  const shown = [...proposals, ...finished].toSorted((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const failed = state.isError || (on && list.isError);
  const again = () => {
    if (state.isError) void state.refetch();
    if (list.isError) void list.refetch();
  };
  return {
    on,
    waiting: proposals.length > 0,
    empty: state.isSuccess && (!on || (list.isSuccess && !proposals.length)),
    content: <>
      {failed && <Notice tone="error" actions={<Button onClick={again}>Try again</Button>}>Couldn’t check Claude’s suggestions.</Notice>}
      {!!shown.length && <Proposals proposals={shown} actions={actions} />}
    </>,
  };
}

type Actions = ReturnType<typeof useProposalActions>;

function Proposals({ proposals, actions }: { proposals: Proposal[]; actions: Actions }) {
  const chores = proposals.some((p) => p.entries.some((e) => e.kind === 'chore'));
  const children = $api.useQuery('get', '/children', {}, { enabled: chores, retry: false });
  const when = useWhen('Today');
  const day = useFamilyTime({ weekday: 'short', month: 'short', day: 'numeric' });
  const busy = !!actions.pending;
  return (
    <>
      {chores && children.isError && (
        <Notice tone="error" actions={<Button onClick={() => { void children.refetch(); }}>Try again</Button>}>Couldn’t check the children’s names.</Notice>
      )}
      {proposals.map(({ id, name, at, until, entries }) => {
        const meals = entries.every((e) => e.kind === 'meal');
        const ordered = meals ? entries.toSorted(mealOrder) : entries;
        const remaining = ordered.filter((e) => !e.added && !e.problem);
        const finished = entries.every((e) => e.added);
        return (
          <Section key={id} className="wrap-anywhere" title={`Suggested by ${name}’s Claude`}
            description={finished ? <span role="status">All added</span> : `${when(at)} · Goes away ${day(until)}`}
            actions={meals && remaining.length > 1 && (
              <Button disabled={busy} onClick={() => { void actions.send(id, remaining); }}>Add all</Button>
            )}
          >
            <List>
              {ordered.map((entry) => (
                <ProposalRow key={entry.id} proposalId={id} entry={entry} kids={children.data?.items} actions={actions} />
              ))}
            </List>
            {!finished && <div className="flex flex-wrap items-center gap-x-2">
              <Button variant="quiet" disabled={busy} onClick={() => { void actions.send(id); }}>
                {actions.pending === id ? 'Putting away…' : 'Put away'}
              </Button>
              <span className="text-meta text-muted-foreground">For every parent. What you added stays.</span>
            </div>}
            {actions.errors[id] && <p role="alert" className="text-meta text-danger-ink">{actions.errors[id]}</p>}
          </Section>
        );
      })}
    </>
  );
}

function mealOrder(a: Entry, b: Entry) {
  return (a.date ?? '').localeCompare(b.date ?? '') || slots.indexOf(a.slot ?? 'dinner') - slots.indexOf(b.slot ?? 'dinner');
}

function ProposalRow({ proposalId, entry, kids, actions }: {
  proposalId: string; entry: Entry; kids: Child[] | undefined; actions: Actions;
}) {
  const quote = useId();
  const { id, date, slot, kind, added } = entry;
  const detail = suggestionDetail(entry, kids);
  const childGone = kind === 'chore' && kids && !kids.some((k) => k.id === entry.childId && !k.archived);
  const problem = entry.problem ?? (childGone ? 'child_gone' : undefined);
  const name = kind === 'meal' && slot && date
    ? `${slotLabels[slot].toLowerCase()}, ${dayLabel(date, { weekday: 'long', month: 'long', day: 'numeric' })}`
    : `chore for ${detail}`;
  // Only the quote comes from Claude. Neither control takes its name from it.
  return (
    <ListRow title={detail} trailing={added ? <Added item={entry} name={name} describedBy={quote} /> : !problem && (
      <Button disabled={!!actions.pending || (kind === 'chore' && (!kids || entry.points === undefined))}
        aria-label={`Add ${name}`} aria-describedby={quote} onClick={() => { void actions.send(proposalId, [entry]); }}>
        {actions.pending === id ? 'Adding…' : 'Add'}
      </Button>
    )}>
      <p id={quote} dir="auto" className="wrap-anywhere text-muted-foreground italic">{`“${entry.title}”`}</p>
      {!added && problem && <p className="mt-1 text-meta text-attention-ink" role="status">{reasons[problem]}</p>}
      {!added && !problem && actions.errors[id] && <p className="mt-1 text-meta text-danger-ink" role="alert">{actions.errors[id]}</p>}
    </ListRow>
  );
}
