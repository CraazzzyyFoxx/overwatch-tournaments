import { describe, expect, it } from "vitest";

import { formatterFor } from "@/lib/datetime/formatter";

import { clock, formatCompact, formatLength, formatPercent, formatSeconds } from "./format";

const ru = formatterFor("ru", "UTC");
const en = formatterFor("en", "UTC");
/** Intl separates with no-break spaces; the assertions read as text. */
const plain = (text: string) => text.replace(/[\u00a0\u202f]/g, " ");

describe("numbers in the reader's language", () => {
  it("writes a fraction as a percentage", () => {
    expect(plain(formatPercent(ru, 0.5085, 1))).toBe("50,9 %");
    expect(formatPercent(en, 0.5085, 1)).toBe("50.9%");
    expect(formatPercent(en, Number.NaN)).toBe("0%");
  });

  it("shortens thousands only", () => {
    expect(formatCompact(ru, 12_480)).toBe("12,5k");
    expect(formatCompact(ru, 3.071)).toBe("3,07");
    expect(formatCompact(en, -1500)).toBe("-1.5k");
  });

  it("names the units of a playing time and drops the hours it does not have", () => {
    expect(plain(formatSeconds(ru, 67_400))).toBe("18 ч 43 мин");
    expect(formatSeconds(en, 67_400)).toBe("18h 43m");
    expect(formatSeconds(en, 59 * 60 + 59)).toBe("59m");
    expect(formatSeconds(en, 3600)).toBe("1h 0m");
    expect(formatSeconds(en, -5)).toBe("0m");
  });

  it("reads a map's length as a clock", () => {
    expect(clock(754)).toBe("12:34");
    expect(clock(59.6)).toBe("1:00");
  });

  it("writes the length of a map from its largest unit down, and nothing for one that was not recorded", () => {
    // Only the space between the units may break a line.
    expect(formatLength(ru, 812)).toBe("13\u00a0мин 32\u00a0с");
    expect(formatLength(en, 48)).toBe("48s");
    expect(formatLength(en, 3870)).toBe("1h 4m 30s");
    expect(formatLength(en, 3600)).toBe("1h 0m 0s");
    expect([null, undefined, 0, Number.NaN].map((value) => formatLength(en, value))).toEqual([null, null, null, null]);
  });
});
