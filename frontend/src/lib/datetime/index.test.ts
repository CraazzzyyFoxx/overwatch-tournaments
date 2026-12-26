import { describe, expect, it, vi } from "vitest";

import { formatDateRange, resolveFormatLocale, resolveTimeZone } from ".";
import { formatterFor } from "./formatter";

describe("resolveFormatLocale", () => {
  it("keeps the viewer's own regional variant of the UI language", () => {
    expect(resolveFormatLocale("en", "en-GB,en;q=0.9")).toBe("en-GB");
    expect(resolveFormatLocale("ru", "ru-RU,ru;q=0.9,en-US;q=0.8")).toBe("ru-RU");
  });

  it("gives a 24-hour viewer their clock in the other language, never AM/PM", () => {
    // The primary tag decides, even with an en-US fallback further down the list.
    expect(resolveFormatLocale("en", "ru-RU,ru;q=0.9,en-US;q=0.8")).toBe("en-u-hc-h23");
    expect(resolveFormatLocale("ru", "en-US,en;q=0.9")).toBe("ru");
  });

  it("falls back to the UI locale without a usable header", () => {
    expect(resolveFormatLocale("en", null)).toBe("en");
    expect(resolveFormatLocale("ru", "*")).toBe("ru");
  });
});

describe("resolveTimeZone", () => {
  it("accepts any zone the runtime knows, spelled as the browser sent it", () => {
    expect(resolveTimeZone("America/New_York")).toBe("America/New_York");
  });

  it("falls back to the workspace default for a missing or bogus cookie", () => {
    expect(resolveTimeZone(undefined)).toBe("Europe/Moscow");
    expect(resolveTimeZone("Mars/Olympus_Mons")).toBe("Europe/Moscow");
  });
});

describe("formatDateRange", () => {
  it("prints tournament days as stored, whatever the viewer's zone", () => {
    const format = formatterFor("en", "America/New_York");
    expect(formatDateRange(format, "2026-10-03T00:00:00Z", "2026-10-04T00:00:00Z")).toBe(
      "Oct 3 \u2013 4, 2026"
    );
  });

  it("spells the range the same, whatever CLDR this runtime ships", () => {
    // The server renders this string and the browser hydrates it on different ICU builds: CLDR 47 puts thin spaces
    // around the dash, CLDR 49 a long dash into Russian ranges.
    const cldr = vi
      .spyOn(Intl.DateTimeFormat.prototype, "formatRange")
      .mockReturnValueOnce("29 нояб.\u2009\u2013\u20092 дек. 2026\u202fг.")
      .mockReturnValueOnce("29 нояб. \u2014 2 дек. 2026 г.");
    const range = () => formatDateRange(formatterFor("ru", "UTC"), "2026-11-29T00:00:00Z", "2026-12-02T00:00:00Z");

    expect([range(), range()]).toEqual(Array(2).fill("29 нояб. \u2013 2 дек. 2026 г."));
    cldr.mockRestore();
  });
});
