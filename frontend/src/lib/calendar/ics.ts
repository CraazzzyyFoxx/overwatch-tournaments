/**
 * An iCalendar (RFC 5545) feed: the text a calendar app subscribes to and
 * reads again every hour.
 */

/** Two instants, or whole days (`YYYY-MM-DD`) with the last one included. */
export type CalendarSpan = { start: Date; end: Date } | { firstDay: string; lastDay: string };

export interface CalendarEvent {
  /** The same for the same thing in every read: a moved match updates its event instead of adding one. */
  uid: string;
  title: string;
  description: string;
  url: string;
  when: CalendarSpan;
}

const DAY_MS = 24 * 60 * 60_000;
/** Octets a content line may take, its line break excluded. */
const LINE_OCTETS = 75;

/** `20261231T180000Z` */
function utcStamp(date: Date): string {
  return date.toISOString().replace(/[-:]|\.\d+/g, "");
}

function escapeText(text: string): string {
  return text
    .replace(/[\\;,]/g, "\\$&")
    .replace(/\r\n|\r|\n/g, "\\n")
    .replace(/\p{Cc}/gu, "");
}

/** Folds by octets, never inside a character; a continuation line's leading space counts. */
function fold(line: string): string {
  let folded = "";
  let octets = 0;
  for (const char of line) {
    const size = Buffer.byteLength(char);
    if (octets + size > LINE_OCTETS) {
      folded += "\r\n ";
      octets = 1;
    }
    folded += char;
    octets += size;
  }
  return folded;
}

function spanLines(when: CalendarSpan): string[] {
  if ("start" in when) return [`DTSTART:${utcStamp(when.start)}`, `DTEND:${utcStamp(when.end)}`];
  // An all-day event ends on the day after its last one.
  const end = new Date(Date.parse(`${when.lastDay}T00:00:00Z`) + DAY_MS).toISOString().slice(0, 10);
  return [
    `DTSTART;VALUE=DATE:${when.firstDay.replaceAll("-", "")}`,
    `DTEND;VALUE=DATE:${end.replaceAll("-", "")}`
  ];
}

export function renderCalendar(name: string, events: readonly CalendarEvent[], now: Date): string {
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//OWT//Tournament calendar//EN",
    "CALSCALE:GREGORIAN",
    `X-WR-CALNAME:${escapeText(name)}`,
    "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
    "X-PUBLISHED-TTL:PT1H",
    ...events.flatMap((event) => [
      "BEGIN:VEVENT",
      `UID:${event.uid}`,
      `DTSTAMP:${utcStamp(now)}`,
      ...spanLines(event.when),
      `SUMMARY:${escapeText(event.title)}`,
      `DESCRIPTION:${escapeText(event.description)}`,
      `URL:${event.url}`,
      "END:VEVENT"
    ]),
    "END:VCALENDAR"
  ];
  return lines.map((line) => `${fold(line)}\r\n`).join("");
}
