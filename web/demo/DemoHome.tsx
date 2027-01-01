import { useState, type ReactNode } from 'react';
import { Button, Checkbox, Sheet } from '@app/design';

import { HomeSource } from '../src/local-home';
import { agent } from './cottage';
import { useDemoPad } from './Pad';
import { loadDrawing } from './Picture';
import { training } from './Plans';
import { ownDisplay } from './family';

let quiet = false;

// This wrapper only supplies what would come from the house and installed
// app. Navigation, forms, display session, layout and controls are the app's.
export default function DemoHome({ children, more, close, extra }: { children: ReactNode; more: boolean; close: () => void; extra?: ReactNode }) {
  const { pad, padFor, view, cancel } = useDemoPad();
  const [browser, setBrowser] = useState(false);
  const [silent, setSilent] = useState(quiet);
  const act = (run: () => void) => () => { run(); close(); };
  return (
    <HomeSource value={{
      send: agent.send, loadPicture: loadDrawing, training,
      ...(!browser && { pad, padFor }),
    }}>
      {children}
      {view && <Sheet title="Parent PIN" open onClose={cancel} className="wall-pad">{view}</Sheet>}
      <Sheet open={more} onClose={close} title="Try more" className="demo-options">
        <div className="grid gap-3 p-4">
          {extra}
          <p>The house and pictures are made up. Use 271828 on the practice pad.</p>
          {ownDisplay() && <>
            <strong>Tasks and hours</strong>
            <div className="flex flex-wrap gap-2">
              {([['usual', 'Usual day'], ['many', 'Many tasks'], ['done', 'Nothing left'], ['over', 'Over the goal'],
                ['stale', 'No answer'], ['unknown', 'No answer for an hour']] as const).map(([value, label]) => (
                <Button key={value} aria-pressed={agent.example === value} onClick={act(() => { agent.choose(value); })}>{label}</Button>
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
