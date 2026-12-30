import { useEffect, useEffectEvent, useState } from 'react';
import { Delete, LockKeyhole } from 'lucide-react';
import { Button, Widget } from '@app/design';
import type { DoorPad } from '../src/client';
import { agent } from './cottage';

type Result = Awaited<ReturnType<DoorPad['showCameras']>>;
interface Question { title: string; device?: string | undefined; editing?: boolean; finish: (answer: Result) => void }
const allowed = 5; // as the house does
let tries = allowed;
let until = 0;

export function useDemoPad() {
  const [question, set] = useState<Question | null>(null);
  const [pad] = useState<DoorPad>(() => {
    const ask = (title: string, device?: string) => new Promise<Result>(finish => { set({ title, device, finish }); });
    return {
      available: true,
      unlock: async device => {
        const reply = await ask(device === 'tide-bolt' ? 'Unlock deck door' : 'Unlock front door', device);
        return reply === 'done' ? agent.unlock(device) : reply;
      },
      showCameras: () => ask('See the den'),
      openGarage: async device => {
        const reply = await ask('Open garage door', device);
        return reply === 'done' ? agent.openGarage(device) : reply;
      },
      alarmOn: agent.alarmOn,
      alarmOff: async device => {
        const reply = await ask('Turn off alarm', device);
        return reply === 'done' ? agent.alarmOff(device) : reply;
      },
    };
  });
  useEffect(() => () => { question?.finish('cancelled'); }, [question]);
  const view = question && <Pad title={question.title} finish={answer => {
    question.finish(answer);
    set(null);
  }} />;
  const askToEdit = () => new Promise<Result>(finish => { set({ title: 'Edit this view', editing: true, finish }); });
  return { pad, view, padFor: question?.device, askToEdit, editing: !!question?.editing, cancel: () => { question?.finish('cancelled'); set(null); } };
}

function Pad({ title, finish }: Question) {
  const [digits, set] = useState('');
  const idle = useEffectEvent(() => { finish('cancelled'); });
  useEffect(() => {
    const timeout = setTimeout(() => { idle(); }, 120_000);
    return () => { clearTimeout(timeout); };
  }, [digits]);
  const [wrong, miss] = useState(false);
  const [seconds, tick] = useState(() => Math.max(0, Math.ceil((until - Date.now()) / 1000)));
  useEffect(() => {
    if (!seconds) return;
    const timer = setInterval(() => {
      if (until <= Date.now()) { tries = allowed; miss(false); }
      tick(Math.max(0, Math.ceil((until - Date.now()) / 1000)));
    }, 500);
    return () => { clearInterval(timer); };
  }, [seconds]);
  function enter(value: string) {
    miss(false);
    if (value.length < 6) {
      set(value);
      return;
    }
    if (value === '271828') {
      tries = allowed;
      finish('done');
    } else {
      set('');
      miss(true);
      if (--tries <= 0) {
        tries = allowed;
        until = Date.now() + 30_000;
        tick(30);
      }
    }
  }
  return (
    <Widget title={title} icon={LockKeyhole} className="practice">
      <p className="house-meta">Practice pad · Use 271828. The app draws the real one.</p>
      <div className="practice-status" role="status">
        {seconds ? 'Paused · Try again in ' + String(seconds) + ' seconds'
          : wrong ? 'Wrong PIN · ' + String(tries) + (tries === 1 ? ' try left' : ' tries left')
          : '● '.repeat(digits.length) + '○ '.repeat(6 - digits.length)}
      </div>
      <div className="practice-grid">
        {'123456789'.split('').map(n => <Button disabled={!!seconds} key={n} onClick={() => { enter(digits + n); }}>{n}</Button>)}
        <Button variant="quiet" onClick={() => { finish(seconds ? 'paused' : 'cancelled'); }}>Cancel</Button>
        <Button disabled={!!seconds} onClick={() => { enter(digits + '0'); }}>0</Button>
        <Button variant="quiet" disabled={!!seconds} aria-label="Erase one digit" onClick={() => { enter(digits.slice(0, -1)); }}><Delete /></Button>
      </div>
    </Widget>
  );
}
