// Calendars, for the walk through the contract (test/access.test.mjs) and for `make dev`.
import { day } from "../outside/calendar.mjs";

const events = () => ({
  from: day(),
  to: day(14),
  timed: [
    { uid: "dentist", title: "Dentist", start: `${day(1)}T15:00:00Z`, end: `${day(1)}T16:00:00Z` },
    { uid: "dinner", title: "Dinner with friends", start: `${day(3)}T22:30:00Z`, end: `${day(4)}T01:00:00Z` },
  ],
  allDay: [{ uid: "visit", title: "Grandma visits", start: day(5), end: day(8) }],
});

export async function make({ home, adult }) {
  const { id: calendarId } = await adult.made("/calendars/house", { name: "Trips", key: "trips", color: "teal", showOnDisplay: true });
  const house = await home.as("service", { scopes: ["calendar:report"] });
  await house.post("/house/calendar", { calendar: "trips", ...events() });
  const { body } = await adult.get(`/calendar?from=${day()}&to=${day(14)}`);
  return { calendarId, eventId: body.events[0].id };
}

export const bodies = { replaceHouseEvents: () => ({ calendar: "trips", ...events() }) };

export async function dev({ home, adult }) {
  if (home.name !== "Maple House") return;
  await adult.made("/calendars", { name: "School", url: "https://calendar.example.test/school.ics", color: "butter", showOnDisplay: true });
  await adult.made("/calendars/house", { name: "Family", key: "family", color: "teal", showOnDisplay: true });
  const house = await home.as("service", { scopes: ["calendar:report"], label: "The house's calendar" });
  await house.post("/house/calendar", { calendar: "family", ...events() });
}
