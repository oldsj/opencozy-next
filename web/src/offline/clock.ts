import { createContext, useContext, useEffect, useState } from 'react';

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

/** "5:40 PM" in a time zone. */
export const timeIn = (timeZone: string | undefined, at: Date | number, format: Intl.DateTimeFormatOptions = { hour: 'numeric', minute: '2-digit' }) =>
  new Intl.DateTimeFormat(undefined, { timeZone, ...format }).format(at);

/** A time of day from the server ("15:30") as people read it: "3:30 PM". */
export const clockLabel = (clock: string) => timeIn('UTC', Date.parse(`2000-01-01T${clock}Z`));

/** Around everything that a family sees: their time zone. A phone or a wall may be set to another one. */
export const FamilyZone = createContext<string | undefined>(undefined);

/** Writes a moment from the server as the family's clock shows it: "5:40 PM". */
export function useFamilyTime(format?: Intl.DateTimeFormatOptions): (iso: string) => string {
  const zone = useContext(FamilyZone);
  return (iso) => timeIn(zone, Date.parse(iso), format);
}

/** A household date: "Nov 3, 2026". Of something old it is all that the server still has. */
export const dateLabel = (day = '') => day && new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', dateStyle: 'medium' }).format(Date.parse(day));

/** A household date as a weekday: "Thursday". */
export const weekday = (day: string) => new Intl.DateTimeFormat(undefined, { timeZone: 'UTC', weekday: 'long' }).format(Date.parse(day));

/** "5:40 PM", or "Thursday 5:40 PM" once that is another day. */
export function timeOrDay(at: number, now: number, timeZone: string): string {
  const time = timeIn(timeZone, at);
  const day = dayIn(timeZone, at);
  return day === dayIn(timeZone, now) ? time : `${weekday(day)} ${time}`;
}
