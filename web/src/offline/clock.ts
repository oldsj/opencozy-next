import { useEffect, useState } from 'react';

/** This device's clock, every few seconds: the wall's own keeps going while nothing is fetched. */
export function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => { setNow(Date.now()); }, 5_000);
    return () => { clearInterval(timer); };
  }, []);
  return now;
}

/** The date in a time zone, as YYYY-MM-DD. */
export const dayIn = (timeZone: string, at: number) =>
  new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(at);

/** A household date as a weekday: "Thursday". */
export const weekday = (day: string) => new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', weekday: 'long' }).format(Date.parse(day));

/** "5:40 PM", or "Thursday 5:40 PM" once that is another day. */
export function timeOrDay(at: number, now: number, timeZone: string): string {
  const time = new Intl.DateTimeFormat(undefined, { timeZone, hour: 'numeric', minute: '2-digit' }).format(at);
  const day = dayIn(timeZone, at);
  return day === dayIn(timeZone, now) ? time : `${weekday(day)} ${time}`;
}
