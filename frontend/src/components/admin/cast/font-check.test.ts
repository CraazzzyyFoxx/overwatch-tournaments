import { describe, expect, it } from "vitest";

import { drawsCyrillic } from "./font-check";

const fallbackWidth = { serif: 90, monospace: 60 };

describe("Russian letters in an uploaded font", () => {
  it("has them when the fallback behind it changes no width", () => {
    expect(drawsCyrillic(() => 72)).toBe(true);
  });

  it("lacks them when even one letter comes from the fallback", () => {
    expect(drawsCyrillic((_, fallback) => fallbackWidth[fallback])).toBe(false);
    expect(
      drawsCyrillic((letter, fallback) => (letter === "Щ" ? fallbackWidth[fallback] : 72))
    ).toBe(false);
  });
});
