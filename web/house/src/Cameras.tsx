import { Camera as CameraIcon, LockKeyhole, Radio, VideoOff } from 'lucide-react';
import { useCallback, useState, useSyncExternalStore, type ReactNode } from 'react';
import { Button, Widget } from '@app/design';
import { label, needsPin, picturePath, type Camera } from './client';
import type { LoadPicture } from './frames';
import { time, useHouse } from './house';

// One same-origin image load. Drawing the decoded frame lets the sheet and
// thumbnail share it without a second request for a no-store URL.
export const loadStill: LoadPicture = (camera, at, signal) => new Promise((resolve, reject) => {
  const image = new Image();
  const fail = () => {
    image.onload = image.onerror = null;
    image.removeAttribute('src');
    reject(new Error('No picture'));
  };
  signal.addEventListener('abort', fail, { once: true });
  image.onerror = fail;
  image.onload = () => {
    signal.removeEventListener('abort', fail);
    resolve(
      <canvas role="img" aria-label={label(camera)} width={image.naturalWidth} height={image.naturalHeight}
        ref={canvas => { canvas?.getContext('2d')?.drawImage(image, 0, 0); }} />,
    );
  };
  image.src = picturePath(camera, at);
});

export function Picture({ camera, live = false, children }: {
  camera: Camera; live?: boolean; children?: (picture: ReactNode, current: boolean) => ReactNode;
}) {
  const { player, view } = useHouse();
  const { name, label } = camera;
  const offset = Math.max(0, view.cameras.findIndex(c => c.name === name)) * 180;
  const watch = useCallback((changed: () => void) => player.watch({ name, label }, live, offset, changed),
    [player, name, label, live, offset]);
  const frame = useSyncExternalStore(watch, () => player.read(name));
  const picture = frame.picture ?? (
    <span className="house-missing" role="status"><VideoOff aria-hidden />No picture
      {frame.at !== null && <span>Last picture at {time(new Date(frame.at).toISOString())}</span>}
    </span>
  );
  return children ? children(picture, frame.picture !== null) : picture;
}

export function Cameras({ cameras, open, single = false }: { cameras: Camera[]; open: (camera: Camera) => void; single?: boolean }) {
  const { view } = useHouse();
  const connected = view.house === 'connected';
  const focus = cameras.find(c => !needsPin(c));
  const only = single && cameras[0];
  if (only) {
    const locked = needsPin(only);
    return (
      <Widget title={label(only)} icon={locked ? LockKeyhole : CameraIcon} className="house-cameras">
        <button type="button" className="house-feature" disabled={!connected} onClick={() => { open(only); }}>
          <span className="house-picture">
            {!connected ? 'Not known' : locked ? <span>Parent PIN needed</span> : <Picture camera={only} />}
          </span>
        </button>
      </Widget>
    );
  }
  return (
    <Widget title="Cameras" icon={CameraIcon} className="house-cameras">
      {focus && (
        <button type="button" className="house-feature" disabled={!connected} onClick={() => { open(focus); }}>
          <span className="house-picture">{connected ? <Picture key={focus.name} camera={focus} /> : <VideoOff />}</span>
          <span className="house-caption">
            <strong>{label(focus)}</strong>
            {focus.moved_at && <span className="house-moved">Movement · {time(focus.moved_at)}</span>}
            {!connected && 'Not known'}
          </span>
        </button>
      )}
      <div className="house-camera-list">
        {cameras.filter(c => c !== focus).map(c => (
          <button key={c.name} type="button" disabled={!connected} onClick={() => { open(c); }}>
            <span className="house-thumb">
              {!connected ? <VideoOff /> : needsPin(c) ? <LockKeyhole /> : <Picture camera={c} />}
            </span>
            <span>{label(c)}{!connected && !focus ? ' · Not known' : needsPin(c) ? ' · PIN' : c.moved_at ? ' · Movement' : ''}</span>
          </button>
        ))}
      </div>
    </Widget>
  );
}

export function CameraView({ camera }: { camera: Camera }) {
  const { pad } = useHouse();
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
    <Picture camera={camera} live>{(picture, current) => (
      <Widget title={label(camera)} icon={current ? Radio : VideoOff} action={current ? 'Live' : null}>
        <div className="house-picture house-live">{picture}</div>
      </Widget>
    )}</Picture>
  );
}
