import { describe, expect, it } from "vitest";

import { clipText, formatCount, plural, safeImageUrl, wrapText } from "./RecapCardArt";

/** Every character is 10px wide. */
const ruler = {
  measureText: (value: string) => ({ width: Array.from(value).length * 10 }) as TextMetrics
};

describe("plural", () => {
  it.each([
    [1, "раз"],
    [2, "раза"],
    [5, "раз"],
    [11, "раз"],
    [12, "раз"],
    [21, "раз"],
    [22, "раза"],
    [111, "раз"],
    [0, "раз"]
  ])("%i -> %s", (n, form) => {
    expect(plural(n, ["раз", "раза", "раз"])).toBe(form);
  });
});

describe("formatCount", () => {
  it("groups thousands with a no-break space", () => {
    expect(formatCount(1234567)).toBe("1\u00a0234\u00a0567");
  });

  it("never prints a malformed number", () => {
    expect(formatCount(Number.NaN)).toBe("0");
    expect(formatCount(-5)).toBe("0");
    expect(formatCount(Number.POSITIVE_INFINITY)).toBe("0");
    expect(formatCount(7.9)).toBe("7");
  });
});

describe("clipText", () => {
  it("leaves text that fits and ends a longer one with an ellipsis within the width", () => {
    expect(clipText(ruler, "abc", 100)).toBe("abc");
    const clipped = clipText(ruler, "abcdefghijklmnop", 100);
    expect(clipped.endsWith("…")).toBe(true);
    expect(Array.from(clipped).length * 10).toBeLessThanOrEqual(100);
  });

  it("cuts by whole characters, so an emoji is never split", () => {
    const clipped = clipText(ruler, "😀😀😀😀😀😀😀😀😀😀😀😀", 60);
    expect(clipped).toBe("😀😀😀😀😀…");
    expect(clipped).not.toMatch(/[\ud800-\udbff](?![\udc00-\udfff])/);
  });
});

describe("wrapText", () => {
  it("wraps on words and keeps to the line budget with an ellipsis", () => {
    expect(wrapText(ruler, "aa bb cc dd", 50, 3)).toEqual(["aa bb", "cc dd"]);
    const lines = wrapText(ruler, "aa bb cc dd ee ff", 50, 2);
    expect(lines).toHaveLength(2);
    expect(lines[1].endsWith("…")).toBe(true);
  });

  it("splits a word that is wider than a line", () => {
    expect(wrapText(ruler, "abcdefghij", 40, 5)).toEqual(["abcd", "efgh", "ij"]);
  });
});

describe("safeImageUrl", () => {
  it("lets through http(s) URLs and same-origin paths", () => {
    expect(safeImageUrl("https://cdn.example.org/h/a.png")).toBe("https://cdn.example.org/h/a.png");
    expect(safeImageUrl("/media/a.png")).toBe("/media/a.png");
  });

  it.each([
    ["data URL", "data:image/png;base64,AAAA"],
    ["blob URL", "blob:https://example.org/1"],
    ["javascript URL", "javascript:alert(1)"],
    ["protocol-relative URL", "//evil.example/a.png"],
    ["URL with credentials", "https://user:pw@cdn.example.org/a.png"],
    ["relative path without a base", "a.png"],
    ["empty string", "  "],
    ["too long", `https://e.org/${"a".repeat(3000)}`]
  ])("refuses %s", (_label, src) => {
    expect(safeImageUrl(src)).toBeNull();
  });

  it("refuses a missing URL", () => {
    expect(safeImageUrl(null)).toBeNull();
    expect(safeImageUrl(undefined)).toBeNull();
  });
});
