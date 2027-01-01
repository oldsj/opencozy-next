import { useState, type ReactNode } from 'react';
import { Button, Checkbox, Sheet } from '@app/design';

import { HomeSource } from '../src/local-home';
import { agent, houseIds } from './cottage';
import { useDemoPad } from './Pad';
import { loadDrawing } from './Picture';
import { plans } from './Plans';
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
      send: agent.send, catalog: houseIds, loadPicture: loadDrawing, personalKinds: ['tasks', 'hours', 'training'],
      ...(!browser && { pad, padFor }), ...(ownDisplay() && { office: plans }),
    }}>
      {children}
      {view && <Sheet title="Parent PIN" open onClose={cancel} className="wall-pad">{view}</Sheet>}
      <Sheet open={more} onClose={close} title="Try more" className="demo-options">
        <div className="grid gap-3 p-4">
          {extra}
          <p>The house and pictures are made up. Use 271828 on the practice pad.</p>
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
