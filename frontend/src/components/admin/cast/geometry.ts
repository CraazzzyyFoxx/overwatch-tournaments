import { CAST_HEIGHT, CAST_WIDTH } from "@/lib/cast/scenes";
import type { CastLayer } from "@/types/cast.types";

/** All in canvas pixels: whoever reads the mouse divides by the canvas scale first. */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export const HANDLES = ["nw", "n", "ne", "e", "se", "s", "sw", "w"] as const;
export type Handle = (typeof HANDLES)[number];

/** A line the moved layer has stuck to: `x` is vertical, `y` horizontal. */
export interface Guide {
  axis: "x" | "y";
  at: number;
}

/** Where edges and centres may stick. */
export interface SnapLines {
  x: number[];
  y: number[];
}

export interface Snap {
  lines: SnapLines;
  /** How near an edge has to come, in canvas pixels. */
  within: number;
}

/** The mouse stops here so a layer cannot be lost by one careless drag; the number fields go down to 1. */
export const MIN_SIZE = 8;
/** The contract's bounds of a layer's place and size. */
export const MAX_EXTENT = 3840;

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));

const place = (value: number) => clamp(Math.round(value), -MAX_EXTENT, MAX_EXTENT);

/** The top layer under a point that the mouse may pick. Layers are listed bottom to top. */
export function hitTest(layers: readonly CastLayer[], x: number, y: number): CastLayer | undefined {
  return layers.findLast((layer) => !layer.hidden && !layer.locked && contains(layer, x, y));
}

export function contains(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.w && y >= rect.y && y <= rect.y + rect.h;
}

/** The canvas's edges and centre, then those of the other layers. */
export function snapLines(others: readonly Rect[]): SnapLines {
  const lines: SnapLines = {
    x: [0, CAST_WIDTH / 2, CAST_WIDTH],
    y: [0, CAST_HEIGHT / 2, CAST_HEIGHT]
  };
  for (const { x, y, w, h } of others) {
    lines.x.push(x, x + w / 2, x + w);
    lines.y.push(y, y + h / 2, y + h);
  }
  return lines;
}

function nearest(lines: readonly number[], value: number, within: number): number | null {
  let best: number | null = null;
  for (const line of lines) {
    const distance = Math.abs(line - value);
    if (distance <= within && (best === null || distance < Math.abs(best - value))) best = line;
  }
  return best;
}

/** Start of a segment after its start, centre or end sticks to the nearest line, and the lines it then lies on. */
function snapSegment(start: number, size: number, lines: readonly number[], within: number) {
  const anchors = [0, size / 2, size];
  let shift: number | null = null;
  for (const anchor of anchors) {
    const line = nearest(lines, start + anchor, within);
    if (line === null) continue;
    const delta = line - start - anchor;
    if (shift === null || Math.abs(delta) < Math.abs(shift)) shift = delta;
  }
  if (shift === null) return { start, at: [] };
  const stuck = start + shift;
  return {
    start: stuck,
    at: [...new Set(lines.filter((line) => anchors.some((anchor) => stuck + anchor === line)))]
  };
}

export function moveRect(
  start: Rect,
  dx: number,
  dy: number,
  snap?: Snap
): { rect: Rect; guides: Guide[] } {
  if (!snap) {
    return { rect: { ...start, x: place(start.x + dx), y: place(start.y + dy) }, guides: [] };
  }
  const x = snapSegment(start.x + dx, start.w, snap.lines.x, snap.within);
  const y = snapSegment(start.y + dy, start.h, snap.lines.y, snap.within);
  return {
    rect: { ...start, x: place(x.start), y: place(y.start) },
    guides: [
      ...x.at.map((at): Guide => ({ axis: "x", at })),
      ...y.at.map((at): Guide => ({ axis: "y", at }))
    ]
  };
}

/** One axis of a resize: the size the handle asks for, stuck to a line when one is near. */
function pull(
  start: number,
  size: number,
  side: -1 | 0 | 1,
  delta: number,
  lines?: number[],
  within = 0
) {
  const wanted = size + side * delta;
  if (side === 0 || !lines) return { size: wanted, line: null };
  const line = nearest(lines, side === 1 ? start + wanted : start + size - wanted, within);
  if (line === null) return { size: wanted, line };
  return { size: side === 1 ? line - start : start + size - line, line };
}

/** The opposite side stays where it is; a side handle that keeps proportions grows the other axis from its middle. */
function anchor(start: number, before: number, after: number, side: -1 | 0 | 1): number {
  if (side === 1) return place(start);
  return place(side === -1 ? start + before - after : start + (before - after) / 2);
}

export function resizeRect(
  start: Rect,
  handle: Handle,
  dx: number,
  dy: number,
  { keepRatio = false, snap }: { keepRatio?: boolean; snap?: Snap } = {}
): { rect: Rect; guides: Guide[] } {
  const sideX = handle.includes("w") ? -1 : handle.includes("e") ? 1 : 0;
  const sideY = handle.includes("n") ? -1 : handle.includes("s") ? 1 : 0;
  const x = pull(start.x, start.w, sideX, dx, snap?.lines.x, snap?.within);
  const y = pull(start.y, start.h, sideY, dy, snap?.lines.y, snap?.within);

  let w = x.size;
  let h = y.size;
  if (keepRatio) {
    const scaleX = x.size / start.w;
    const scaleY = y.size / start.h;
    const byX =
      sideY === 0 || (sideX !== 0 && (x.line !== null || (y.line === null && scaleX >= scaleY)));
    const scale = clamp(
      byX ? scaleX : scaleY,
      Math.min(1, MIN_SIZE / Math.min(start.w, start.h)),
      MAX_EXTENT / Math.max(start.w, start.h)
    );
    w = start.w * scale;
    h = start.h * scale;
  } else {
    // A hairline plate is thinner than the minimum on purpose: dragging must not fatten it.
    w = clamp(w, Math.min(MIN_SIZE, start.w), MAX_EXTENT);
    h = clamp(h, Math.min(MIN_SIZE, start.h), MAX_EXTENT);
  }
  w = Math.max(1, Math.round(w));
  h = Math.max(1, Math.round(h));

  const rect = {
    x: anchor(start.x, start.w, w, sideX),
    y: anchor(start.y, start.h, h, sideY),
    w,
    h
  };
  const guides: Guide[] = [];
  if (x.line !== null && Math.abs((sideX === 1 ? rect.x + w : rect.x) - x.line) < 1) {
    guides.push({ axis: "x", at: x.line });
  }
  if (y.line !== null && Math.abs((sideY === 1 ? rect.y + h : rect.y) - y.line) < 1) {
    guides.push({ axis: "y", at: y.line });
  }
  return { rect, guides };
}
