import { describe, expect, it } from "vitest";

import type { CastAsset } from "@/types/cast.types";

import { castShades } from "./palette";
import { CAST_HEIGHT, CAST_WIDTH } from "./scenes";
import { DOORS_END, drawTransition, stingerFileName, stingerMoments } from "./stinger";
import { TEMPLATE_DOCUMENT } from "./template";

const shades = castShades("#e42134");
const asset = (id: number, kind: CastAsset["kind"]) => ({ id, kind, url: `/media/cast/3/${id}` }) as CastAsset;
const styleWith = (file: CastAsset | null, switch_ms = 750) => ({
  document: { ...TEMPLATE_DOCUMENT, transition: { asset_id: file?.id ?? null, switch_ms } },
  assets: file ? [file] : []
});

/** Whether the doors `t` seconds in cover a point: the drawing is run on a context that keeps the polygons. */
function covers(t: number, x: number, y: number): boolean {
  const polygons: [number, number][][] = [];
  drawTransition(
    {
      clearRect: () => undefined,
      createLinearGradient: () => ({ addColorStop: () => undefined }),
      beginPath: () => polygons.push([]),
      moveTo: (px: number, py: number) => polygons.at(-1)!.push([px, py]),
      lineTo: (px: number, py: number) => polygons.at(-1)!.push([px, py]),
      fill: () => undefined
    } as unknown as CanvasRenderingContext2D,
    t,
    { theme: null, shades, picture: null }
  );
  return polygons.some((corners) => {
    const sides = corners.map(([ax, ay], index) => {
      const [bx, by] = corners[(index + 1) % corners.length];
      return Math.sign((bx - ax) * (y - ay) - (by - ay) * (x - ax));
    });
    return sides.every((side) => side >= 0) || sides.every((side) => side <= 0);
  });
}

describe("the doors", () => {
  const grid = [0, 0.25, 0.5, 0.75, 1].flatMap((x) =>
    [1, CAST_HEIGHT / 2, CAST_HEIGHT - 1].map((y) => [x * CAST_WIDTH, y])
  );
  const coveredAt = (t: number) => grid.filter(([x, y]) => covers(t, x, y)).length;

  it("hide the whole scene from before OBS changes it until the new one comes into sight", () => {
    const { change, reveal } = stingerMoments(styleWith(null));
    expect(change).toBeLessThan(reveal);
    for (const t of [change - 400, change, change + 400, reveal]) expect(coveredAt(t / 1000)).toBe(grid.length);
  });

  it("leave nothing of themselves on the scenes before and after", () => {
    expect([coveredAt(0), coveredAt(DOORS_END)]).toEqual([0, 0]);
  });
});

describe("stingerMoments", () => {
  it("asks the organizer only about a video of their own", () => {
    expect(stingerMoments(styleWith(asset(1, "video"), 400))).toEqual({ change: 400, reveal: 400 });
    expect(stingerMoments(styleWith(asset(1, "image"), 400))).toEqual(stingerMoments(styleWith(null)));
  });
});

describe("stingerFileName", () => {
  const nameOf = (file: CastAsset | null, colour = "#e42134", logo = "/media/logo.png") =>
    stingerFileName("gnc", styleWith(file), castShades(colour), logo);

  it("is another one for every other look, and the same for the same", () => {
    const names = [
      nameOf(null),
      nameOf(null, "#1fd1b8"),
      // These two differ only in the dark end of the doors.
      nameOf(null, "#ff4b00"),
      nameOf(null, "#ff4c00"),
      nameOf(null, "#e42134", "/media/new-logo.png"),
      nameOf(asset(1, "image")),
      nameOf(asset(2, "video"))
    ];
    expect(new Set(names).size).toBe(names.length);
    expect(nameOf(null)).toBe(names[0]);
    for (const name of names) expect(name).toMatch(/^owt-gnc-transition-[0-9a-z]+\.webm$/);
    // Another theme covers the screen its own way.
    const themed = { ...styleWith(null), document: { ...styleWith(null).document, theme: "arena" as const } };
    expect(names).not.toContain(stingerFileName("gnc", themed, shades, "/media/logo.png"));
    // The scenes' own colour is not in a finished video.
    expect(nameOf(asset(2, "video"), "#1fd1b8")).toBe(names.at(-1));
  });
});
