import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Tablet, Tv } from 'lucide-react';
import { useState } from 'react';

import { Button, ChoiceGroup, Notice, PageHeader, PointsBadge, pointsLabel, RewardTile, Sheet } from '@app/design';

import { APP_NAME } from '../app-name';
import { client, errorCode, errorMessage, isAnswer, useAttempts, type Today } from '../api/client';
import { screenTimeChanged } from '../api/native';
import type { components } from '../api/schema.gen';
import { useOffline, usePoll } from '../offline/on-device';
import { keep } from '../offline/saved';

type Reward = components['schemas']['Reward'];

const rewardsKey = ['display', 'rewards'] as const;

const screenIcon = (r: Reward) =>
  r.kind !== 'screen_time' ? undefined : r.target === 'tv' ? <Tv size={28} strokeWidth={1.8} /> : <Tablet size={28} strokeWidth={1.8} />;

// The wall display's Rewards: a child picks who they are, then a reward. The points are spent
// at once and come back if an adult says no; screen time needs no yes and is banked at once. On a
// child's own device (`childId`), there is no choosing who.
export function DisplayRewards({ today, todayKey, childId: own }: { today: Today | undefined; todayKey: readonly unknown[]; childId?: string | undefined }) {
  const queryClient = useQueryClient();
  const [chosen, setChildId] = useState<string | null>(null);
  const childId = own ?? chosen;
  const [choosing, setChoosing] = useState<Reward | null>(null);
  const [sent, setSent] = useState<Reward | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [retry, setRetry] = useState<string | null>(null); // the sheet's own problem: try again, or look at the price
  const attempts = useAttempts('redeem');
  const offline = useOffline();
  const rewards = useQuery({
    queryKey: rewardsKey,
    queryFn: async () => {
      const { data } = await client.GET('/rewards');
      if (!data) throw new Error('Rewards could not be loaded.');
      return data.rewards;
    },
    refetchInterval: usePoll(60_000),
    ...keep,
  });

  const children = today?.children.map((c) => c.child) ?? [];
  const child = children.find((c) => c.id === childId);
  if (!child && own) return null; // the day hasn't loaded yet
  if (!child) {
    return (
      <section className="flex flex-col gap-6">
        <PageHeader title="Rewards" description="Who’s choosing?" />
        <ChoiceGroup
          label="Who’s choosing?"
          choices={children.map((c) => ({ value: c.id, label: c.name, detail: pointsLabel(c.points) }))}
          onChoose={(id) => { setChildId(id); setSent(null); setProblem(null); }}
        />
      </section>
    );
  }

  // One request per choice: a retry after a lost answer reuses its key, so the points are spent once.
  const attemptFor = (reward: Reward) => `${child.id}:${reward.id}`;
  // Closing the sheet forgets no key: the request may be on its way, or its answer lost. Only an answer
  // does, so choosing it again can't spend twice.
  const close = () => {
    setChoosing(null);
    setRetry(null);
  };
  // While a request for it is open, the sheet shows the price that goes with that one, not the list's.
  const choose = (reward: Reward) => {
    const open = attempts.open(attemptFor(reward)) as { expectedCost?: number } | undefined;
    setChoosing({ ...reward, cost: open?.expectedCost ?? reward.cost });
    setRetry(null);
  };
  const ask = async () => {
    if (!choosing) return;
    setBusy(true);
    setRetry(null);
    const { header, body } = attempts.request(attemptFor(choosing), { rewardId: choosing.id, expectedCost: choosing.cost });
    try {
      const { data, error, response } = await client.POST('/children/{childId}/redemptions', {
        params: { path: { childId: child.id }, header },
        body,
      });
      const done = response.status === 201 && typeof data?.id === 'string';
      const refused = isAnswer(error) && [400, 404, 409, 422].includes(response.status);
      if (!done && !refused) {
        // Not about this request (a proxy's page, a session that ended): it or an earlier try may be done,
        // so keep the key and let them try again.
        setRetry('Couldn’t send that. Try again.');
        return;
      }
      attempts.settle(attemptFor(choosing));
      if (errorCode(error) === 'price_changed') {
        // Nothing was spent. Show the new price in the same sheet and ask again.
        const { data: fresh } = await rewards.refetch();
        const now = fresh?.find((r) => r.id === choosing.id);
        if (now && now.cost !== body.expectedCost) {
          setChoosing((open) => (open?.id === now.id ? now : open));
          setRetry('The price has changed. Do you still want it?');
          await queryClient.invalidateQueries({ queryKey: todayKey });
          return;
        }
      }
      if (done) {
        // On the child's iPad, iPad time bought here lifts the shields now.
        if (own) screenTimeChanged();
        setSent(choosing);
        setProblem(null);
      } else {
        setSent(null);
        setProblem(errorMessage(error));
      }
      // Unless they closed it meanwhile and look at another one.
      setChoosing((open) => (open?.id === choosing.id ? null : open));
      await queryClient.invalidateQueries({ queryKey: todayKey });
    } catch {
      setRetry('Couldn’t reach the server. Check the connection and try again.');
    } finally {
      setBusy(false);
    }
  };
  const short = choosing ? choosing.cost - child.points : 0;

  return (
    <section className="flex flex-col gap-6">
      <PageHeader
        title={own ? 'Rewards' : `${child.name}’s rewards`}
        description="Choose something to spend your points on."
        actions={
          <>
            <PointsBadge points={child.points} />
            {!own && <Button onClick={() => { setChildId(null); }}>Someone else</Button>}
          </>
        }
      />
      {sent && (
        sent.kind === 'screen_time' ? (
          <Notice tone="success" title={`You got ${sent.title}`}>It’s added to your {sent.target === 'tv' ? 'TV' : 'iPad'} time.</Notice>
        ) : (
          <Notice tone="info" title={`Asked for ${sent.title}`}>
            An adult will see it in the inbox. If they say no, you get {pointsLabel(sent.cost)} back.
          </Notice>
        )
      )}
      {problem && <Notice tone="error">{problem}</Notice>}
      {offline && !rewards.data && <p className="m-0 text-muted-foreground">Rewards show here once {APP_NAME} is back.</p>}
      <div className="grid grid-cols-2 gap-4 md:grid-cols-4">
        {(rewards.data ?? []).map((reward) => (
          <RewardTile
            key={reward.id}
            name={reward.title}
            cost={reward.cost}
            balance={child.points}
            icon={screenIcon(reward)}
            disabled={!reward.available || reward.cost > child.points}
            onSelect={() => { choose(reward); }}
          />
        ))}
      </div>
      <Sheet
        open={choosing !== null}
        onClose={close}
        title={choosing ? `Choose ${choosing.title}?` : ''}
        description={
          choosing &&
          (short > 0
            ? `${child.name} needs ${pointsLabel(short)} more for this.`
            : `This uses ${String(choosing.cost)} of ${child.name}’s ${pointsLabel(child.points)}.${choosing.kind === 'screen_time' ? '' : ' If an adult says no, the points come back.'}`)
        }
        footer={
          <>
            <Button onClick={close}>Not now</Button>
            {short <= 0 && (
              <Button variant="primary" disabled={busy || offline} onClick={() => void ask()}>{offline ? 'Can’t spend points offline' : 'Ask for it'}</Button>
            )}
          </>
        }
      >
        {retry && <Notice tone="error">{retry}</Notice>}
      </Sheet>
    </section>
  );
}
