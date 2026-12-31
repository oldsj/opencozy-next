import { useId } from 'react';
import type { LoadPicture, Source } from '../src/frames';

function Tree({ x, y, size, gold = false }: { x: number; y: number; size: number; gold?: boolean }) {
  return (
    <g transform={`translate(${String(x)} ${String(y)}) scale(${String(size)})`}>
      <path fill="var(--profile-sand-ink)" d="M-9 0 0-151 9 0Z" />
      <g fill={gold ? 'var(--profile-peach-base)' : 'var(--profile-sage-base)'}>
        <circle cy="-135" r="54" /><circle cx="-34" cy="-94" r="43" /><circle cx="38" cy="-106" r="49" />
      </g>
      <path d="M0-6v-126m0 60-39-39m40 24 36-32" stroke="var(--profile-sage-ink)" strokeWidth="6" fill="none" />
      <path d="M-58-137q12-65 72-51-50 12-72 51M24-141q37-9 57 20-27-15-57-20" fill="var(--profile-butter-line)" />
    </g>
  );
}

function GardenGate() {
  return <>
    <path fill="var(--profile-sand-line)" d="M336 192 305 230 122 320H530L355 230Z" />
    <g stroke="var(--profile-sand-ink)" strokeWidth="3">
      {Array.from({ length: 26 }, (_, i) => <path key={i} fill="var(--profile-sand-base)" transform={'translate(' + String(i * 25) + ')'} d="M0 218v-76l11-8 11 8v76Z" />)}
      <path d="M0 155h640M0 200h640" strokeWidth="9" />
      <path d="M240 217V131Q327 90 417 131V217Z" fill="var(--profile-teal-ink)" />
      <path d="M245 207 411 138m-166 0h166v69H245Z" fill="none" stroke="var(--profile-sage-base)" strokeWidth="8" />
      <path strokeWidth="24" d="M222 225V111M434 225V111" />
    </g>
    <path d="M205 118l17-20 17 20m178 0 17-20 17 20" fill="var(--profile-sand-ink)" />
    <circle cx="389" cy="175" r="6" fill="var(--profile-butter-base)" />
    <Tree x={80} y={232} size={1.28} /><Tree x={568} y={228} size={1.15} gold />
    <g className="drift" fill="var(--profile-butter-line)">
      <path d="M308 245q-20-7-6-31l8 14 9-18 1 19q16 5 12 17Z" /><circle cx="313" cy="231" r="2" fill="var(--foreground)" />
    </g>
  </>;
}

function Pond() {
  return <>
    <ellipse cx="335" cy="242" rx="292" ry="92" fill="var(--profile-teal-base)" />
    <path d="M160 206q148-65 324-12l-127 2 98 12-246 6Z" fill="var(--profile-sky-line)" />
    <g className="drift" fill="var(--profile-butter-soft)">
      {[0, 1, 2].map(i => <g key={i} transform={'translate(' + String(243 + 65 * i) + ' ' + String(217 + 12 * i) + ')'}>
        <path d="M-6 0q9 13 51-3C40 22 0 20-6 0" /><circle cx="3" r="12" fill="var(--profile-sage-ink)" />
        <path d="M-7 1h-15l15 4" fill="var(--attention)" />
      </g>)}
    </g>
    <Tree x={65} y={195} size={1.26} /><Tree x={547} y={183} size={0.98} />
  </>;
}

function Building({ porch }: { porch: boolean }) {
  return <>
    <path d="M250 231 0 308v12h156l180-89" fill="var(--profile-sand-base)" />
    <path d="M160 238V105l131-66 145 66v133" fill={porch ? 'var(--profile-sky-base)' : 'var(--profile-peach-base)'} />
    <path d="m130 118 161-85 171 85" fill="none" stroke="var(--profile-teal-ink)" strokeWidth="21" />
    <path d="M218 240V125h88v115M335 142h66v56h-66Z" stroke="var(--profile-butter-soft)" strokeWidth="9" fill="var(--profile-teal-ink)" />
    <path d="M366 144v53m-30-27h65" stroke="var(--profile-butter-soft)" strokeWidth="6" />
    {porch ? <path d="M172 238h189v26H172zm-26 27h237v23H146z" fill="var(--profile-sand-line)" />
      : <path d="m225 134 75 96m0-96-75 96" stroke="var(--profile-butter-soft)" strokeWidth="6" />}
    <Tree x={523} y={225} size={1.26} /><Tree x={42} y={231} size={0.84} />
  </>;
}

// A stalled request never delivers a frame. The same deadline and retry
// loop run here and for an actual still.
export const loadDrawing: LoadPicture = (camera, _at, signal) => {
  if (camera.name === 'garden-gate' && document.documentElement.dataset.frozen === 'true') {
    return new Promise<never>((_, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('No picture')); }, { once: true });
    });
  }
  return Promise.resolve(<Drawing camera={camera} live />);
};

export function Drawing({ camera, live }: { camera: Source; live: boolean }) {
  const id = useId();
  return (
    <svg viewBox="0 0 640 320" preserveAspectRatio="xMidYMid slice" data-camera={camera.name} className={live ? 'moving' : ''} role="img" aria-label={'Drawing of the ' + camera.label}>
      <defs><linearGradient id={id} x2="0" y2="1">
        <stop stopColor="var(--profile-sky-line)" /><stop offset=".52" stopColor="var(--profile-butter-soft)" />
      </linearGradient></defs>
      <path fill={'url(#' + id + ')'} d="M0 0h640v320H0z" />
      <circle cx="418" cy="70" r="40" fill="var(--profile-butter-line)" />
      <path className="drift" fill="var(--surface)" d="M80 62q2-16 24-14 29-39 59 0 23-4 27 14M437 32q7-13 17-10 22-28 43 0 14-2 19 10" />
      <path fill="var(--profile-teal-line)" d="M0 170Q143 15 314 125Q478 34 640 106V200H0" />
      <path fill="var(--profile-teal-ink)" d="M0 133Q185 60 342 160Q524 93 640 114V220H0" />
      <path fill="var(--profile-sage-base)" d="M0 166h640v154H0Z" />
      <path fill="var(--profile-sage-ink)" d="M0 202 640 248v72H0Z" />
      {camera.name === 'garden-gate' ? <GardenGate /> : camera.name === 'pond' ? <Pond />
        : camera.name === 'den' ? <>
          <path fill="var(--profile-sand-line)" fillRule="evenodd" d="M0 0h640v320H0zM125 38v139h175V38Z" />
          <path stroke="var(--profile-sand-ink)" strokeWidth="12" d="M210 38v140M125 108h175" />
          <rect x="258" y="120" rx="32" width="312" height="160" fill="var(--profile-teal-ink)" />
          <rect x="226" y="193" rx="20" width="371" height="78" fill="var(--profile-teal-base)" />
        </> : <Building porch={camera.name === 'front-step'} />}
      {camera.name !== 'den' && [0, 1].map(side => (
        <g key={side} transform={side ? 'translate(640 0) scale(-1 1)' : ''}>
          {Array.from({ length: 21 }, (_, i) => <circle key={i} cx={i * 8} cy={236 + i * 5} r={33 + i * 11 % 26}
            fill={i % 2 ? 'var(--profile-sage-ink)' : 'var(--profile-teal-ink)'} />)}
          {Array.from({ length: 51 }, (_, i) => <circle key={i} cx={i * 37 % 178} cy={207 + (i * 37 % 178) * 0.48 + i * 43 % 59} r={i % 5 + 2}
            fill={i % 3 ? 'var(--profile-butter-line)' : 'var(--profile-peach-base)'} />)}
        </g>
      ))}
    </svg>
  );
}
