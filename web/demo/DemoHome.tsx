import { useCallback, useState, type ReactNode } from 'react';
import { Button, Checkbox, Sheet } from '@app/design';

import { HomeSource } from '../src/local-home';
import { houseMark, type Send } from '../src/house/stream';
import { agent } from './cottage';
import { useDemoPad } from './Pad';
import { loadDrawing } from './Picture';
import { plans, training, type Example } from './Plans';
import { ownDisplay } from './family';

let quiet = false;

// This wrapper only supplies what would come from the house and installed
// app. Navigation, forms, display session, layout and controls are the app's.
export default function DemoHome({ children, more, close }: { children: ReactNode; more: boolean; close: () => void }) {
  const { pad, padFor, view, cancel } = useDemoPad();
  const [browser, setBrowser] = useState(false);
  const [silent, setSilent] = useState(quiet);
  const [example, choose] = useState<Example>('usual');
  const send = useCallback<Send>((path, init) => {
    if (path === '/house/plans') return Promise.resolve(Response.json(plans(example), { headers: { [houseMark]: '1' } }));
    return agent.send(path, init);
  }, [example]);
  const act = (run: () => void) => () => { run(); close(); };
  return (
    <HomeSource value={{
      send, loadPicture: loadDrawing, training,
      ...(!browser && { pad, padFor }),
    }}>
      {children}
      {view && <Sheet title="Parent PIN" open onClose={cancel} className="wall-pad">{view}</Sheet>}
      <Sheet open={more} onClose={close} title="Try more" className="demo-options">
        <div className="grid gap-3 p-4">
          <p>The house and pictures are made up. Use 271828 on the practice pad.</p>
          {ownDisplay() && <>
            <strong>Tasks and hours</strong>
            <div className="flex flex-wrap gap-2">
              {([['usual', 'Usual day'], ['many', 'Many tasks'], ['done', 'Nothing left'], ['over', 'Over the goal'],
                ['stale', 'No answer'], ['unknown', 'No answer for an hour']] as const).map(([value, label]) => (
                <Button key={value} aria-pressed={example === value} onClick={act(() => { choose(value); })}>{label}</Button>
              ))}
            </div>
          </>}
          <Checkbox label="Plain browser" checked={browser} onChange={e => { setBrowser(e.target.checked); }} />
          <Checkbox label="House silent" checked={silent} onChange={e => {
            quiet = e.target.checked;
            setSilent(quiet);
            agent.silent(quiet);
          }} />
          <Button disabled={silent} onClick={act(() => { agent.unknownBolt(); })}>Front door · Not known</Button>
          <Button disabled={silent} onClick={act(() => { agent.stall(); })}>Garage door gets stuck</Button>
          <Button disabled={silent} onClick={act(() => { agent.ring(); })}>The alarm rings</Button>
          <Button disabled={silent} onClick={act(() => { agent.failNext(); })}>Fail the next change</Button>
          <Button variant="quiet" onClick={() => { window.location.reload(); }}>Start again</Button>
        </div>
      </Sheet>
    </HomeSource>
  );
}
