import type { HTMLAttributes } from 'react';

import { cx } from '../cx';

export type DashboardItemSize = 'full' | 'half';

export type DashboardGridProps = HTMLAttributes<HTMLDivElement>;

/**
 * A dashboard view on the wall display: its cards in order, each the full width or half of it. Two
 * halves in a row sit side by side. On a narrow screen every card is full. More cards than fit scroll.
 */
export function DashboardGrid({ className, ...props }: DashboardGridProps) {
  return <div {...props} className={cx('oc-dash', className)} />;
}

export interface DashboardItemProps extends HTMLAttributes<HTMLDivElement> {
  size: DashboardItemSize;
}

export function DashboardItem({ className, size, ...props }: DashboardItemProps) {
  return <div {...props} className={cx('oc-dash__item', `oc-dash__item--${size}`, className)} />;
}
