import type { ReactNode } from 'react';

import { DashboardGrid, DashboardItem } from '@app/design';
import type { ViewCard } from './view-cards';

export interface Slot {
  id: string;
  size: ViewCard['size'];
  content: ReactNode;
}

// Use the same keyed children at both widths. Folding a screen must not
// dismiss an open camera, restart a request or lose the current editor.
export function Layout({ cards, fill = false }: { cards: Slot[]; fill?: boolean }) {
  return (
    <DashboardGrid fill={fill}>
      {cards.map(({ id, size, content }) => (
        <DashboardItem key={id} size={size}>{content}</DashboardItem>
      ))}
    </DashboardGrid>
  );
}
