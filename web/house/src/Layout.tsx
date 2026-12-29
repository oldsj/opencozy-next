import { useSyncExternalStore, type ReactNode } from 'react';

export interface Card {
  id: string;
  content: ReactNode;
}

export interface Arrangement {
  id: string;
  large: boolean;
  hidden: boolean;
}

const regular = '(min-width: 40rem)';
function subscribe(resize: () => void) {
  const width = matchMedia(regular);
  width.addEventListener('change', resize);
  return () => { width.removeEventListener('change', resize); };
}

/** In the family's order, fill left then right. A full-width card starts a new pair of stacks. */
export function Layout({ cards, arrangement }: { cards: Card[]; arrangement?: Arrangement[] | undefined }) {
  const wide = useSyncExternalStore(subscribe, () => matchMedia(regular).matches);
  const known = new Map(cards.map(card => [card.id, card.content]));
  const order = [...(arrangement ?? []), ...cards.filter(card => !arrangement?.some(row => row.id === card.id))
    .map(({ id }) => ({ id, large: false, hidden: false }))];
  const items = order.filter(row => !row.hidden && known.has(row.id));
  if (!items.length) return <p>There’s nothing here yet.</p>;

  const groups: ReactNode[] = [];
  let left: ReactNode[] = [];
  let right: ReactNode[] = [];
  function flush() {
    if (!left.length && !right.length) return;
    groups.push(
      <div key={groups.length} className="house-grid">
        <div className="house-column">{left}</div>
        <div className="house-column">{right}</div>
      </div>,
    );
    left = [];
    right = [];
  }

  for (const { id, large } of items) {
    const slot = <div key={id} className={large ? 'house-slot house-wide' : 'house-slot'} data-card={id}>{known.get(id)}</div>;
    if (!wide || large) {
      flush();
      groups.push(slot);
    } else {
      const second = arrangement ? left.length > right.length : id === 'cameras' || id === 'rules';
      (second ? right : left).push(slot);
    }
  }
  flush();
  return <div className="house-column">{groups}</div>;
}
