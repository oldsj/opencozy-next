import { useEffect, useState, type HTMLAttributes } from 'react';
import { Star } from 'lucide-react';

import { cx } from '../cx';
import { pointsWord } from '../points';

export interface PointsBadgeProps extends HTMLAttributes<HTMLSpanElement> {
  points: number;
  /** Previous balance, only during a confirmed award on this screen. */
  countFrom?: number | undefined;
  /** The unit after the number; "point" or "points" by default. */
  label?: string | undefined;
}

/** A small pill with a star: "12 points", "1 point". */
export function PointsBadge({ className, countFrom, label, points, ...props }: PointsBadgeProps) {
  return (
    <span {...props} className={cx('oc-points-badge', className)}>
      <Star aria-hidden="true" size={15} strokeWidth={2.2} />
      {countFrom !== undefined && countFrom < points && !window.matchMedia('(prefers-reduced-motion: reduce)').matches ? (
        <>
          <strong className="oc-visually-hidden">{points}</strong>
          <CountUp key={points} from={countFrom} to={points} />
        </>
      ) : <strong>{points}</strong>}{' '}
      <span>{label ?? pointsWord(points)}</span>
    </span>
  );
}

function CountUp({ from, to }: { from: number; to: number }) {
  const [value, setValue] = useState(from);
  useEffect(() => {
    const start = performance.now();
    let frame = requestAnimationFrame(step);
    function step(now: number) {
      const progress = Math.max(0, Math.min(1, (now - start) / 480));
      setValue(from + Math.round((to - from) * (1 - (1 - progress) ** 2)));
      if (progress < 1) frame = requestAnimationFrame(step);
    }
    return () => { cancelAnimationFrame(frame); };
  }, [from, to]);
  return <strong aria-hidden="true">{value}</strong>;
}
