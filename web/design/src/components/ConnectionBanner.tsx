import type { ReactNode } from 'react';

import { Notice, type NoticeProps } from './Notice';

export type ConnectionBannerStatus = 'live' | 'stale' | 'offline';

export interface ConnectionBannerProps extends Omit<NoticeProps, 'tone' | 'title' | 'children'> {
  /** `live` renders nothing. */
  status: ConnectionBannerStatus;
  /** When the shown data was last confirmed (offline: the server last reached), already formatted for the household: "4:12 pm". */
  lastUpdated?: ReactNode;
  /** Overrides the default sentence. */
  children?: ReactNode;
}

const BODIES = {
  stale: 'OpenCozy could not be reached, so this shows the last information it had.',
  offline: 'Ticks are saved and sent later. Everything else waits until OpenCozy is back.',
} as const;

/**
 * Says the screen is showing saved data (`stale`) or cannot send anything (`offline`), and when it
 * was last updated. It sits above the content it describes; the TopBar's StatusPill only flags it.
 */
export function ConnectionBanner({ children, lastUpdated, status, ...props }: ConnectionBannerProps) {
  if (status === 'live') return null;
  const title = status === 'stale' ? 'This may be out of date' : lastUpdated != null ? <>Offline since {lastUpdated}</> : 'Offline';
  return (
    <Notice {...props} tone="attention" title={title}>
      {children ?? BODIES[status]}
      {status === 'stale' && lastUpdated != null && <> Last updated {lastUpdated}.</>}
    </Notice>
  );
}
