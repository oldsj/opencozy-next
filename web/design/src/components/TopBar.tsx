import { Volume2, VolumeX } from 'lucide-react';
import type { HTMLAttributes, ReactNode } from 'react';

import { cx } from '../cx';
import { Button } from './Button';

export interface TopBarProps extends HTMLAttributes<HTMLElement> {
  /** Local time formatted for the household, e.g. "10:53". */
  time: ReactNode;
  /** Day period such as "PM", set smaller beside the time. Omit for 24-hour clocks. */
  period?: ReactNode;
  /** Friendly local date, e.g. "Sunday, September 13". */
  date: ReactNode;
  householdName?: ReactNode;
  /** Degraded connection status (a StatusPill). The healthy state renders nothing. */
  status?: ReactNode;
  /** Weather or adult-management controls. */
  actions?: ReactNode;
  /** Sound for confirmed ticks on this screen. */
  sound?: { on: boolean; toggle: () => void };
}

/** The ambient clock and date at the top of family screens. */
export function TopBar({ actions, className, date, householdName, period, sound, status, time, ...props }: TopBarProps) {
  const Speaker = sound?.on ? Volume2 : VolumeX;
  return (
    <header {...props} className={cx('oc-top-bar', className)}>
      <div className="oc-top-bar__ambient">
        <p className="oc-top-bar__time">
          <time>{time}</time>
          {period && <span className="oc-top-bar__period">{period}</span>}
        </p>
        <div className="oc-top-bar__context">
          <p className="oc-top-bar__date">{date}</p>
          {householdName && <p className="oc-top-bar__household">{householdName}</p>}
        </div>
      </div>
      {(status ?? actions ?? sound) && (
        <div className="oc-top-bar__actions">
          {status}
          {sound && (
            <Button className="oc-top-bar__sound" variant="quiet" role="switch" aria-checked={sound.on} aria-label="Sound" onClick={sound.toggle}>
              <Speaker aria-hidden="true" size={20} />
              {sound.on ? 'Sound on' : 'Sound off'}
            </Button>
          )}
          {actions}
        </div>
      )}
    </header>
  );
}
