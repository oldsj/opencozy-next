import type { HTMLAttributes } from 'react';

import { cx } from '../cx';

export type DashboardItemSize = 'full' | 'half';

export interface DashboardGridProps extends HTMLAttributes<HTMLDivElement> {
  /** A half with nothing beside it takes the full width, for cards whose sizes nobody chose. */
  fill?: boolean;
}

/**
 * A dashboard view on the wall display: its cards in order, each the full width or half of it. Two
 * halves in a row sit side by side. On a narrow screen every card is full. More cards than fit scroll.
 */
export function DashboardGrid({ className, fill = false, ...props }: DashboardGridProps) {
  return <div {...props} className={cx('oc-dash', fill && 'oc-dash--fill', className)} />;
}

export interface DashboardItemProps extends HTMLAttributes<HTMLDivElement> {
  size: DashboardItemSize;
}

export function DashboardItem({ className, size, ...props }: DashboardItemProps) {
  return <div {...props} className={cx('oc-dash__item', `oc-dash__item--${size}`, className)} />;
}
