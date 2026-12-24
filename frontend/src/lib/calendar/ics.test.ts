import { describe, expect, it } from "vitest";

import { renderCalendar, type CalendarEvent } from "./ics";

const NOW = new Date("2026-12-24T10:00:00.123Z");
const event = (patch: Partial<CalendarEvent>): CalendarEvent => ({
  uid: "encounter-1@owt.test",
  title: "A — B",
  description: "Cup",
  url: "https://owt.test/encounters/1",
  when: { start: new Date("2026-12-31T18:00:00Z"), end: new Date("2026-12-31T19:30:00Z") },
  ...patch
});
const unfold = (ics: string) => ics.replaceAll("\r\n ", "").split("\r\n");

describe("renderCalendar", () => {
  it("writes a timed event in UTC with CRLF line ends", () => {
    const ics = renderCalendar("Cup", [event({})], NOW);

    expect(ics.replaceAll("\r\n", "")).not.toMatch(/[\r\n]/);
    expect(ics.endsWith("END:VCALENDAR\r\n")).toBe(true);
    expect(unfold(ics)).toEqual(
      expect.arrayContaining([
        "X-WR-CALNAME:Cup",
        "REFRESH-INTERVAL;VALUE=DURATION:PT1H",
        "X-PUBLISHED-TTL:PT1H",
        "DTSTAMP:20261224T100000Z",
        "DTSTART:20261231T180000Z",
        "DTEND:20261231T193000Z"
      ])
    );
  });

  it("folds at 75 octets without splitting a character", () => {
    const title = `${"Щ".repeat(60)}😀${"é".repeat(60)}`;
    const ics = renderCalendar("Cup", [event({ title })], NOW);

    for (const line of ics.split("\r\n")) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(ics).not.toContain("\ufffd");
    expect(Buffer.from(ics).toString("utf8")).toBe(ics);
    expect(unfold(ics)).toContain(`SUMMARY:${title}`);
  });

  it("escapes text and keeps an injected line inside its value", () => {
    const lines = unfold(
      renderCalendar("Cup", [event({ title: "A, B; C\\D", description: "one\r\nEND:VEVENT\u0007" })], NOW)
    );

    expect(lines).toContain("SUMMARY:A\\, B\\; C\\\\D");
    expect(lines).toContain("DESCRIPTION:one\\nEND:VEVENT");
    expect(lines.filter((line) => line === "END:VEVENT")).toHaveLength(1);
  });

  it("ends an all-day event on the day after its last one, across a month too", () => {
    const lines = unfold(
      renderCalendar("Cup", [event({ when: { firstDay: "2026-12-30", lastDay: "2026-12-31" } })], NOW)
    );

    expect(lines).toContain("DTSTART;VALUE=DATE:20261230");
    expect(lines).toContain("DTEND;VALUE=DATE:20270101");
  });
});
