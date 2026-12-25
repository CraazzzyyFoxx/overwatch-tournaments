import { describe, expect, it } from "vitest";

import { castPalette } from "@/lib/cast/palette";
import { createLayer } from "@/lib/cast/layer-factory";
import type { CastBracketLayer } from "@/types/cast.types";

import { bracketLook } from "./bracket-look";

const AUTO = { a: null, b: null, event: null };
const DARK = "#0d0d13";
const TEXT = "#5a3310";

/** Dark brown text, as on an organizer's cream plate, over a card whose own fill is dark. */
const look = (patch: Partial<CastBracketLayer>) => {
  const layer = createLayer("bracket", { id: "bracket" }) as CastBracketLayer;
  return bracketLook({ ...layer, style: { ...layer.style, color: TEXT }, ...patch }, castPalette(AUTO, AUTO), new Map());
};

describe("bracketLook", () => {
  it("writes on a see-through fill in the layer's own colour", () => {
    for (const fill of ["transparent", "#ffffff1a"] as const) {
      const { winner, score, strip } = look({ winner: fill, score: fill, strip: fill });
      expect([winner.ink, score.ink, strip?.ink]).toEqual([TEXT, TEXT, TEXT]);
    }
  });

  it("writes on a fill that covers the card in dark or white, whichever reads", () => {
    const { winner, score, strip } = look({ winner: "#ffd23f", score: "#2f1a45a8", strip: "#1b2a4a" });
    expect([winner.ink, score.ink, strip?.ink]).toEqual([DARK, "#ffffff", "#ffffff"]);
  });
});
