import { useEffect, useState } from 'react';

import type { Today } from '../api/client';
import type { Recorded } from '../offline/device';
import { storage, type Place, type Tick } from '../offline/saved';

// Two soft taps a sixth apart. The brighter overtone falls away first.
function chime(audio: AudioContext) {
  const start = audio.currentTime;
  function tone(hz: number, delay: number, length: number, peak: number) {
    const at = start + delay;
    const voice = audio.createOscillator();
    const gain = audio.createGain();
    voice.frequency.value = hz;
    gain.gain.setValueAtTime(0, at);
    gain.gain.linearRampToValueAtTime(peak, at + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, at + length);
    voice.connect(gain).connect(audio.destination);
    voice.start(at);
    voice.stop(at + length);
  }
  tone(440, 0, 0.29, 0.095);
  tone(880, 0, 0.13, 0.026);
  tone(740, 0.125, 0.47, 0.115);
  tone(1480, 0.125, 0.18, 0.023);
}

function speaker() {
  let audio: AudioContext | undefined;
  let quietUntil = 0;
  let idle: ReturnType<typeof setTimeout> | undefined;
  const rest = () => {
    if (audio?.state !== 'running') return;
    // Let a chime from a slow answer finish before the audio clock stops.
    if (audio.currentTime < quietUntil) idle = setTimeout(rest, 800);
    else void audio.suspend().catch(() => undefined);
  };
  return {
    // Called synchronously in the tap. Never queue a sound on a suspended context.
    prepare() {
      try {
        audio ??= new AudioContext();
        clearTimeout(idle);
        idle = setTimeout(rest, 10_000);
        if (audio.state !== 'running') void audio.resume().catch(() => undefined);
      } catch { /* Sound is optional. */ }
    },
    play() {
      if (audio?.state !== 'running' || audio.currentTime < quietUntil) return;
      quietUntil = audio.currentTime + 0.8;
      try { chime(audio); } catch { /* The tick still counts. */ }
    },
    close: () => {
      clearTimeout(idle);
      void audio?.close().catch(() => undefined);
      audio = undefined;
      quietUntil = 0;
    },
  };
}

interface Celebration {
  status: Recorded;
  childId: string;
  itemId: string;
  groupId: string;
  from: number;
  to: number;
}

export function useCelebration(place: Place, readDay: () => Today | undefined) {
  const key = `${storage.name(place)}:sound`;
  const [on, setOn] = useState(() => {
    try { return localStorage.getItem(key) !== 'off'; } catch { return true; }
  });
  const [speakerHere] = useState(speaker);
  useEffect(() => speakerHere.close, [speakerHere]);
  const toggle = () => {
    if (on) speakerHere.close();
    setOn(!on);
    try { localStorage.setItem(key, on ? 'off' : 'on'); } catch { /* This page only. */ }
  };

  const [active, setActive] = useState<Celebration[]>([]);
  useEffect(() => {
    if (!active.length) return;
    const timer = setTimeout(() => { setActive([]); }, 550);
    return () => { clearTimeout(timer); };
  }, [active]);

  // Read the refreshed day once. A later poll, approval or undo can never trigger this.
  const prepare = (tap: Pick<Tick, 'day' | 'itemId'> & { childId: string }, from: number) => {
    if (on) speakerHere.prepare();
    return (status: Recorded) => {
      const day = readDay();
      if (document.hidden || day?.householdDay !== tap.day) return;
      const child = day.children.find((c) => c.child.id === tap.childId);
      const group = child?.groups.find((g) => g.items.some((i) => i.id === tap.itemId && i.state === status));
      if (!child || !group) return;
      if (on) speakerHere.play();
      if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
      const to = status === 'complete' && (group.kind === 'chores' || group.done) ? child.child.points : from;
      setActive((rows) => [...rows, { status, childId: tap.childId, itemId: tap.itemId, groupId: group.id, from, to }]);
    };
  };
  return {
    sound: { on, toggle },
    prepare,
    active,
    countFrom: (id: string, points: number) => active.find((a) => a.childId === id && a.to === points && a.from < points)?.from,
  };
}
