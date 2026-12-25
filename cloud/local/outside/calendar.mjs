// Somebody else's calendars, behind links that only their family has.
export const address = ["https://calendar.example.test", "https://moved.example.test"];

/** What is at an address: a text, or what makes a Response. Everybody else gets the week below. */
export const files = new Map();
/** Every address that was asked for. */
export const asked = [];

export async function answer({ url }) {
  asked.push(url);
  const file = files.get(url) ?? (url === `${address[0]}/school.ics` ? week() : undefined);
  if (file === undefined) return new Response("Nothing here", { status: 404 });
  return typeof file === "function" ? file() : new Response(file, { headers: { "Content-Type": "text/calendar" } });
}

/** The date that is this many days from today, where the made-up families live. */
export const day = (days = 0) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-CA", { timeZone: "America/New_York" });

/** A calendar file. An event is its lines, without the BEGIN and END. */
export const calendar = (...events) => ["BEGIN:VCALENDAR", "VERSION:2.0", ...events.flatMap((lines) => ["BEGIN:VEVENT", ...lines, "END:VEVENT"]), "END:VCALENDAR", ""].join("\r\n");

const plain = (date) => date.replaceAll("-", "");
/** An event at a time of day in New York. */
export const at = (uid, date, time, title, ...more) => [`UID:${uid}`, `DTSTART;TZID=America/New_York:${plain(date)}T${time}`, "DURATION:PT1H", `SUMMARY:${title}`, ...more];
/** One on whole days. */
export const whole = (uid, date, title, ...more) => [`UID:${uid}`, `DTSTART;VALUE=DATE:${plain(date)}`, `SUMMARY:${title}`, ...more];

const week = () =>
  calendar(
    at("swimming", day(-7), "160000", "Swimming", "RRULE:FREQ=WEEKLY", "LOCATION:The pool"),
    at("choir", day(-20), "153000", "Choir", "RRULE:FREQ=DAILY;INTERVAL=3"),
    at("play", day(4), "180000", "School play", "STATUS:TENTATIVE"),
    whole("pictures", day(2), "Picture day"),
  );
