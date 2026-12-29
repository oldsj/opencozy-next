import type { ReactNode } from 'react';
import { cx } from '@app/design';

export interface Card {
  id: string;
  content: ReactNode;
}

export interface Arrangement {
  id: string;
  large: boolean;
  hidden: boolean;
}

/** The only decision about where cards stand. A parent can replace the default order. */
export function Layout({ cards, arrangement }: { cards: Card[]; arrangement?: Arrangement[] | undefined }) {
  const order = arrangement ?? cards.map(({ id }) => ({ id, large: false, hidden: false }));
  const items = order.filter(row => !row.hidden && cards.some(c => c.id === row.id));
  if (!items.length) return <p>There’s nothing here yet.</p>;
  return (
    <div className={cx('house-grid', !arrangement && 'house-default')}>
      {items.map(({ id, large }) => (
        <div key={id} className={cx('house-slot', large && 'house-wide')} data-card={id}>
          {cards.find(card => card.id === id)?.content}
        </div>
      ))}
    </div>
  );
}
