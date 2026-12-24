import { describe, expect, it } from "vitest";

import { castColorsClash, castPalette, castShades, luminance, inkOn, resolveCastColor } from "./palette";

const AUTO = { a: null, b: null, event: null };
const contrast = (one: string, two: string) => {
  const [low, high] = [luminance(one), luminance(two)].sort((a, b) => a - b);
  return (high + 0.05) / (low + 0.05);
};
/** A pure hue as hex, through the platform's own rounding. */
const ofHue = (h: number) => {
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (0.5 - 0.5 * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
};

describe("castShades", () => {
  it("keeps every text shade readable on its plate, whatever the hue", () => {
    for (let hue = 0; hue < 360; hue += 5) {
      const shades = castShades(ofHue(hue));
      expect(contrast(shades.main, shades.plate), `main at ${hue}`).toBeGreaterThan(7);
      expect(contrast(shades.body, shades.plate), `body at ${hue}`).toBeGreaterThan(7);
      expect(contrast(shades.soft, shades.plate), `soft at ${hue}`).toBeGreaterThan(4.5);
    }
  });

  it("leaves a grey hero grey", () => {
    const { main } = castShades("#8a8a8a");
    expect(main.slice(1, 3)).toBe(main.slice(3, 5));
  });
});

describe("castPalette", () => {
  it("takes the sides from the captains' heroes", () => {
    const palette = castPalette(AUTO, { a: "#ed93c7", b: "#7bb5ff", event: null });
    expect(palette.a).toEqual(castShades("#ed93c7"));
    expect(palette.b).toEqual(castShades("#7bb5ff"));
  });

  it("moves side b away when both heroes have one colour", () => {
    for (let hue = 0; hue < 360; hue += 15) {
      const a = ofHue(hue);
      const palette = castPalette(AUTO, { a, b: ofHue(hue + 20), event: null });
      expect(palette.a).toEqual(castShades(a));
      expect(castColorsClash(palette.a.fill, palette.b.fill), `hue ${hue}`).toBe(false);
    }
  });

  it("never repaints a colour the organizer chose", () => {
    const both = castPalette({ a: "#ff0000", b: "#ff2200", event: null }, AUTO);
    expect([both.a, both.b]).toEqual([castShades("#ff0000"), castShades("#ff2200")]);
    const onlyB = castPalette({ a: null, b: "#ff0000", event: null }, { ...AUTO, a: "#ff2200" });
    expect(onlyB.b).toEqual(castShades("#ff0000"));
    expect(castColorsClash(onlyB.a.fill, onlyB.b.fill)).toBe(false);
  });

  it("falls back to two different colours when no hero is known", () => {
    const palette = castPalette(AUTO, { a: null, b: "not a colour", event: null });
    expect(castColorsClash(palette.a.fill, palette.b.fill)).toBe(false);
  });
});

describe("resolveCastColor", () => {
  const palette = castPalette(AUTO, AUTO);
  it("resolves shades, bare names, hex and transparent", () => {
    expect(resolveCastColor("a", palette)).toBe(palette.a.main);
    expect(resolveCastColor("event-plate", palette)).toBe(palette.event.plate);
    expect(resolveCastColor("#12345678", palette)).toBe("#12345678");
    expect(resolveCastColor("transparent", palette)).toBe("transparent");
  });
});

describe("inkOn", () => {
  it("reads on any fill, a see-through one by what is under it", () => {
    expect(inkOn("#ffd23f", "#14161e")).toBe("#0d0d13");
    expect(inkOn("#1b2a4a", "#14161e")).toBe("#ffffff");
    expect(inkOn("#ffffff1a", "#14161e")).toBe("#ffffff");
    expect(inkOn("transparent", "#f0f0f0")).toBe("#0d0d13");
  });
});
