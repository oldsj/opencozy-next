import { Camera as CameraIcon, LockKeyhole, Radio, VideoOff } from 'lucide-react';
import { useState } from 'react';
import { Button, Widget } from '@app/design';
import { label, needsPin, picturePath, type Camera } from './client';
import { time, useHouse } from './house';

// For agents serving a JPEG still and a multipart JPEG stream. Other live players
// plug into HouseProvider at this same boundary.
export function CameraPicture({ camera, live }: { camera: Camera; live: boolean }) {
  const [failed, setFailed] = useState(false);
  return failed ? <span className="house-missing"><VideoOff aria-hidden />No picture</span>
    : <img src={picturePath(camera, live)} alt={label(camera)} onError={() => { setFailed(true); }} />;
}

export function Cameras({ cameras, open }: { cameras: Camera[]; open: (camera: Camera) => void }) {
  const { Picture, view } = useHouse();
  const connected = view.house === 'connected';
  const focus = cameras.find(c => !needsPin(c));
  return (
    <Widget title="Cameras" icon={CameraIcon} className="house-cameras">
      {focus && (
        <button type="button" className="house-feature" disabled={!connected} onClick={() => { open(focus); }}>
          <span className="house-picture">{connected ? <Picture key={focus.name + (focus.moved_at ?? '')} camera={focus} live={false} /> : <VideoOff />}</span>
          <span className="house-caption">
            <strong>{label(focus)}</strong>
            {focus.moved_at && <span className="house-moved">Movement · {time(focus.moved_at)}</span>}
            {!connected && 'No picture'}
          </span>
        </button>
      )}
      <div className="house-camera-list">
        {cameras.filter(c => c !== focus).map(c => (
          <button key={c.name} type="button" disabled={!connected} onClick={() => { open(c); }}>
            <span className="house-thumb">
              {!connected ? <VideoOff /> : needsPin(c) ? <LockKeyhole /> : <Picture key={c.moved_at} camera={c} live={false} />}
            </span>
            <span>{label(c)}{needsPin(c) ? ' · PIN' : c.moved_at ? ' · Movement' : ''}</span>
          </button>
        ))}
      </div>
    </Widget>
  );
}

export function CameraView({ camera }: { camera: Camera }) {
  const { Picture, pad } = useHouse();
  const [answer, set] = useState('');
  async function ask() {
    set('Waiting…');
    try {
      set(await pad.showCameras());
    } catch {
      set('house_silent');
    }
  }
  // No image element, URL or preload until the installed pad returns success.
  if (needsPin(camera) && answer !== 'done') {
    return (
      <Widget title={label(camera)} icon={LockKeyhole}>
        <div className="house-stack">
          {pad.available ? (
            <Button variant="primary" disabled={answer === 'Waiting…'} onClick={() => void ask()}>Enter parent PIN</Button>
          ) : <p>Use the app to see this camera.</p>}
          <p role="status">{answer === 'paused' ? 'Try again later.' : answer === 'house_silent' ? 'No word from the house.' : ''}</p>
        </div>
      </Widget>
    );
  }
  return (
    <Widget title={label(camera)} icon={Radio} action="Live">
      <div className="house-picture"><Picture camera={camera} live /></div>
    </Widget>
  );
}
