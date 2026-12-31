import { useSyncExternalStore, type ReactNode } from 'react';
import type { ViewCard } from './views';

export interface Slot {
  id: string;
  size: ViewCard['size'];
  content: ReactNode;
}

const regular = '(min-width: 40rem)';
function subscribe(resize: () => void) {
  const width = matchMedia(regular);
  width.addEventListener('change', resize);
  return () => { width.removeEventListener('change', resize); };
}

// Compact screens follow the list. On wide screens alternate half cards
// between independent columns. A full card starts a fresh pair of columns.
export function Layout({ cards }: { cards: Slot[] }) {
  const wide = useSyncExternalStore(subscribe, () => matchMedia(regular).matches);
  if (!cards.length) return <p>There’s nothing here yet.</p>;
  const groups: ReactNode[] = [];
  let left: ReactNode[] = [];
  let right: ReactNode[] = [];
  function flush() {
    if (!left.length) return;
    groups.push(
      <div key={groups.length} className="house-grid">
        <div className="house-column">{left}</div>
        <div className="house-column">{right}</div>
      </div>,
    );
    left = [];
    right = [];
  }
  for (const { id, content, size } of cards) {
    const slot = <div key={id} className={size === 'full' ? 'house-slot house-wide' : 'house-slot'} data-card={id}>{content}</div>;
    if (!wide || size === 'full') {
      flush();
      groups.push(slot);
    } else (left.length > right.length ? right : left).push(slot);
  }
  flush();
  return <div className="house-column">{groups}</div>;
}
