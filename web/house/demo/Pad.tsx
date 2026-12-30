import { useEffect, useState } from 'react';
import { Delete, LockKeyhole } from 'lucide-react';
import { Button, Widget } from '@app/design';
import type { DoorPad } from '../src/client';
import { agent } from './cottage';

type Result = Awaited<ReturnType<DoorPad['showCameras']>>;
interface Question { device?: string; editing?: boolean; finish: (answer: Result) => void }
const allowed = 5; // as the house does
let tries = allowed;
let until = 0;

export function useDemoPad() {
  const [question, set] = useState<Question | null>(null);
  const [pad] = useState<DoorPad>(() => ({
    available: true,
    unlock: async device => {
      const reply = await new Promise<Result>(finish => { set({ device, finish }); });
      return reply === 'done' ? agent.unlock(device) : reply;
    },
    showCameras: () => new Promise<Result>(finish => { set({ finish }); }),
  }));
  useEffect(() => () => { question?.finish('cancelled'); }, [question]);
  const view = question && <Pad device={question.device} editing={!!question.editing} finish={answer => {
    question.finish(answer);
    set(null);
  }} />;
  const askToEdit = () => new Promise<Result>(finish => { set({ editing: true, finish }); });
  return { pad, view, askToEdit, editing: !!question?.editing, cancel: () => { question?.finish('cancelled'); set(null); } };
}

function Pad({ device, finish, editing }: { device: string | undefined; finish: Question['finish']; editing: boolean }) {
  const [digits, set] = useState('');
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
    <Widget title={editing ? 'Edit this view' : device === 'tide-bolt' ? 'Unlock deck door' : device ? 'Unlock front door' : 'See the den'} icon={LockKeyhole} className="practice">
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
