import { describe, expect, it } from "vitest";

import type { CastLayer } from "@/types/cast.types";
import {
  HANDLES,
  MIN_SIZE,
  hitTest,
  moveRect,
  resizeRect,
  snapLines,
  type Handle
} from "./geometry";

const start = { x: 100, y: 200, w: 300, h: 150 };
const right = start.x + start.w;
const bottom = start.y + start.h;

describe("resizing", () => {
  const grown: Record<Handle, typeof start> = {
    nw: { x: 90, y: 180, w: 310, h: 170 },
    n: { x: 100, y: 180, w: 300, h: 170 },
    ne: { x: 100, y: 180, w: 310, h: 170 },
    e: { x: 100, y: 200, w: 310, h: 150 },
    se: { x: 100, y: 200, w: 310, h: 170 },
    s: { x: 100, y: 200, w: 300, h: 170 },
    sw: { x: 90, y: 200, w: 310, h: 170 },
    w: { x: 90, y: 200, w: 310, h: 150 }
  };

  it.each(HANDLES)("%s moves only its own sides", (handle) => {
    const dx = handle.includes("w") ? -10 : 10;
    const dy = handle.includes("n") ? -20 : 20;
    expect(resizeRect(start, handle, dx, dy).rect).toEqual(grown[handle]);
  });

  it.each(HANDLES)("%s stops at the minimum size and keeps the opposite side", (handle) => {
    const dx = handle.includes("w") ? 5000 : -5000;
    const dy = handle.includes("n") ? 5000 : -5000;
    const { rect } = resizeRect(start, handle, dx, dy);
    const wide = handle === "n" || handle === "s";
    const tall = handle === "e" || handle === "w";
    expect(rect.w).toBe(wide ? start.w : MIN_SIZE);
    expect(rect.h).toBe(tall ? start.h : MIN_SIZE);
    expect(handle.includes("w") ? rect.x + rect.w : rect.x).toBe(
      handle.includes("w") ? right : start.x
    );
    expect(handle.includes("n") ? rect.y + rect.h : rect.y).toBe(
      handle.includes("n") ? bottom : start.y
    );
  });

  it("keeps a hairline as thin as it is", () => {
    expect(resizeRect({ ...start, h: 2 }, "e", 50, 0).rect).toEqual({ ...start, w: 350, h: 2 });
  });

  it("keeps proportions from a corner and from a side", () => {
    expect(resizeRect(start, "se", 300, 0, { keepRatio: true }).rect).toEqual({
      ...start,
      w: 600,
      h: 300
    });
    expect(resizeRect(start, "nw", -300, 0, { keepRatio: true }).rect).toEqual({
      x: -200,
      y: 50,
      w: 600,
      h: 300
    });
    // A side handle grows the other axis evenly around its middle.
    expect(resizeRect(start, "e", 300, 0, { keepRatio: true }).rect).toEqual({
      x: 100,
      y: 125,
      w: 600,
      h: 300
    });
  });

  it("sticks the dragged side to a line, and keeps proportions while stuck", () => {
    const snap = { lines: { x: [500], y: [] }, within: 6 };
    expect(resizeRect(start, "e", 96, 0, { snap })).toEqual({
      rect: { ...start, w: 400 },
      guides: [{ axis: "x", at: 500 }]
    });
    expect(resizeRect(start, "se", 96, 0, { snap, keepRatio: true })).toEqual({
      rect: { ...start, w: 400, h: 200 },
      guides: [{ axis: "x", at: 500 }]
    });
    expect(resizeRect(start, "e", 90, 0, { snap }).guides).toEqual([]);
  });

  it("gives whole pixels", () => {
    const { rect } = resizeRect(start, "nw", 0.4, 10.6);
    expect(Object.values(rect).every(Number.isInteger)).toBe(true);
    expect(rect.y + rect.h).toBe(bottom);
  });
});

describe("moving", () => {
  const snap = { lines: snapLines([{ x: 1000, y: 40, w: 200, h: 100 }]), within: 6 };

  it("sticks the centre to the canvas centre", () => {
    const { rect, guides } = moveRect(start, 960 - 250 - 4, 500, snap);
    expect(rect.x + rect.w / 2).toBe(960);
    expect(guides).toContainEqual({ axis: "x", at: 960 });
  });

  it("sticks an edge to another layer and to the canvas edge", () => {
    const { rect, guides } = moveRect(start, 1000 - 100 + 3, -200 + 5, snap);
    expect(rect).toEqual({ ...start, x: 1000, y: 0 });
    expect(guides).toEqual([
      { axis: "x", at: 1000 },
      { axis: "y", at: 0 }
    ]);
  });

  it("goes exactly where it is pulled without lines, in whole pixels", () => {
    expect(moveRect(start, 0.4, 3.7)).toEqual({ rect: { ...start, x: 100, y: 204 }, guides: [] });
  });
});

describe("picking", () => {
  const layer = (id: string, patch: Partial<CastLayer> = {}) =>
    ({
      id,
      type: "shape",
      x: 0,
      y: 0,
      w: 100,
      h: 100,
      hidden: false,
      locked: false,
      ...patch
    }) as CastLayer;

  it("takes the top layer that is neither hidden nor locked", () => {
    const layers = [
      layer("back"),
      layer("front"),
      layer("locked", { locked: true }),
      layer("hidden", { hidden: true })
    ];
    expect(hitTest(layers, 50, 50)?.id).toBe("front");
    expect(hitTest(layers, 150, 50)).toBeUndefined();
  });
});
