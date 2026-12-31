import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';

import { AppFrame, Notice, PageHeader, useSurface } from '@app/design';

import { client } from '../api/client';
import { LocalHome } from '../local-home';
import { keep, type Who } from '../offline/saved';
import { FamilyZone } from '../offline/clock';
import { DeviceProvider, useDevice, usePoll } from '../offline/on-device';
import { CantReach } from '../offline/notices';
import { TodayBoard } from './today';

// The wall display. Unpaired, it shows a code for an adult to enter under Displays; once the
// adult has, it collects its session and shows Today. It keeps the day, for when OpenCozy can't be
// reached (../offline).
export function DisplayPage() {
  // The wall display is full screen at kiosk size, outside the adult pages' reading column.
  useSurface('kiosk');
  return (
    <DeviceProvider place="display">
      <Display />
    </DeviceProvider>
  );
}

function Display() {
  const { status, who, paired } = useDevice();
  if (who) return <Paired key={who.household.id} household={who.household} />;
  if (status === 'ended') return <Pairing onPaired={paired} />;
  return status === 'offline' ? <CantReach /> : null;
}

function Paired({ household }: Pick<Who, 'household'>) {
  // What this wall display may show, and the pages a parent chose for it.
  const session = useQuery({
    queryKey: ['display', 'session'],
    queryFn: async () => {
      const { data } = await client.GET('/display/session');
      if (!data) throw new Error('What this display shows could not be loaded.');
      return data;
    },
    staleTime: 5 * 60_000,
    refetchInterval: usePoll(5 * 60_000),
    ...keep,
  });
  return (
    <FamilyZone value={household.timeZone}>
      <LocalHome enabled={session.data?.household.id === household.id && session.data.scopes.includes('home')}>
        <TodayBoard household={household} session={session.isLoading ? undefined : session.data ?? null} />
      </LocalHome>
    </FamilyZone>
  );
}

// How long to wait before asking again: the server's Retry-After when it sent one (429, 503).
function retryAfter(response: Response, fallbackMs: number): number {
  const seconds = Number(response.headers.get('Retry-After'));
  return Number.isFinite(seconds) && seconds > 0 ? Math.min(seconds, 300) * 1000 : fallbackMs;
}

function Pairing({ onPaired }: { onPaired: () => void }) {
  const [code, setCode] = useState<string | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);

  // Ask for a code, then ask every few seconds whether an adult has entered it.
  useEffect(() => {
    const run = { stopped: false };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const poll = async () => {
      const { data, response } = await client.POST('/display/pairings/claim');
      if (run.stopped) return;
      if (response.status === 200 && data) {
        onPaired();
        return;
      }
      if (response.status === 404) {
        setAttempt((n) => n + 1); // expired: start over with a new code
        return;
      }
      timer = setTimeout(() => void poll(), retryAfter(response, 3000));
    };
    void (async () => {
      const { data, response } = await client.POST('/display/pairings');
      if (run.stopped) return;
      if (response.status !== 201 || !data) {
        setProblem('Pairing could not start. Trying again in a moment.');
        timer = setTimeout(() => { setAttempt((n) => n + 1); }, retryAfter(response, 30000));
        return;
      }
      setProblem(null);
      setCode(data.code);
      timer = setTimeout(() => void poll(), 3000);
    })();
    return () => {
      run.stopped = true;
      clearTimeout(timer);
    };
  }, [attempt, onPaired]);

  return (
    <AppFrame contentClassName="grid place-content-center gap-6 text-center">
      <PageHeader title="Pair this display" description="On your phone or computer, open Displays and enter this code." />
      {problem && <Notice tone="attention">{problem}</Notice>}
      {code && (
        <p className="text-center font-mono text-6xl tracking-widest" aria-label={`Pairing code ${code.split('').join(' ')}`}>
          {code}
        </p>
      )}
    </AppFrame>
  );
}
