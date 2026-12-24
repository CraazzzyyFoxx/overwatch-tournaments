import { describe, expect, it } from "vitest";

import { playerIds } from "./ids";
import { contrast, dominantHue, hexHue, paletteOf } from "./palette";
import { fitBlock, fitLine, textWidth } from "./text";

const pixels = (...runs: [count: number, rgb: [number, number, number]][]) =>
  new Uint8Array(runs.flatMap(([count, rgb]) => Array.from({ length: count }, () => rgb).flat()));

describe("paletteOf", () => {
  it("keeps every text colour readable on its plate, and none of them white, whatever the art", () => {
    for (let hue = 0; hue < 360; hue += 1) {
      const { plate, title, body, soft } = paletteOf(hue);
      for (const text of [title, body, soft]) {
        expect(contrast(text, plate), `hue ${hue} ${text}`).toBeGreaterThanOrEqual(4.5);
        expect(contrast(text, "#ffffff"), `hue ${hue} ${text}`).toBeGreaterThan(1.5);
      }
    }
  });
});

describe("dominantHue", () => {
  it("follows the largest area, not the brightest spot, and ignores black, white and grey", () => {
    const hue = dominantHue(pixels([60, [200, 150, 30]], [20, [255, 0, 0]], [200, [0, 0, 0]], [200, [255, 255, 255]], [200, [128, 128, 128]]));
    expect(hue).toBeCloseTo(hexHue("#c8961e"), 0);
  });

  it("holds a red that lies on both sides of zero together", () => {
    const hue = dominantHue(pixels([50, [220, 20, 30]], [50, [220, 30, 20]]));
    expect(Math.min(hue as number, 360 - (hue as number))).toBeLessThan(4);
  });

  it("has no answer for a picture without colour", () => {
    expect(dominantHue(pixels([100, [90, 90, 90]]))).toBeNull();
  });
});

describe("text fitting", () => {
  it("shrinks a long name to its line and leaves a short one at the largest size", () => {
    expect(fitLine("senj", 400, 88)).toBe(88);
    const name = "Непобедимые";
    const size = fitLine(name, 300, 88);
    expect(size).toBeLessThan(88);
    expect(textWidth(name, size)).toBeLessThanOrEqual(303);
  });

  it("wraps at spaces before it shrinks, and never lets one word stick out", () => {
    expect(fitBlock("Funny Cup #14", 368, 290, 92)).toBeGreaterThan(fitLine("Funny Cup #14", 368, 92));
    const size = fitBlock("Тхапитанский турнир №3", 368, 290, 92);
    expect(textWidth("Тхапитанский", size)).toBeLessThanOrEqual(368);
  });
});

describe("playerIds", () => {
  it("takes at most ten positive integers, each once", () => {
    expect(playerIds("3,1,3,-2,0,x,1.5,,7")).toEqual([3, 1, 7]);
    expect(playerIds(Array.from({ length: 30 }, (_, i) => i + 1).join(","))).toHaveLength(10);
    expect(playerIds(null)).toEqual([]);
  });
});
