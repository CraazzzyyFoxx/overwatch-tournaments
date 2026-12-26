import { describe, expect, it } from "vitest";

import { HOLD_MS, isOldScene, transitionTime } from "./scene-change";

const CHANGE = 750;
const at = (now: number, readyAt: number | null) => transitionTime({ startedAt: 1000, readyAt }, CHANGE, now);

describe("transitionTime", () => {
  it("runs through when the next scene is ready before the change", () => {
    expect([1000, 1400, 1750, 2000].map((now) => at(now, 1300))).toEqual([0, 400, 750, 1000]);
  });

  it("stands at the change until the next scene is ready, and goes on from there", () => {
    expect([1750, 2500].map((now) => at(now, null))).toEqual([CHANGE, CHANGE]);
    expect([2500, 2600].map((now) => at(now, 2500))).toEqual([CHANGE, CHANGE + 100]);
  });

  it("does not keep the viewers behind shut doors for a scene that never comes", () => {
    const open = 1000 + CHANGE + HOLD_MS;
    expect([open, open + 100].map((now) => at(now, null))).toEqual([CHANGE, CHANGE + 100]);
    // Ready at last, but the doors have opened meanwhile.
    expect(at(open + 200, open + 150)).toBe(CHANGE + 200);
  });
});

it("knows a scene of yesterday from one of this broadcast", () => {
  const server_time = "2026-01-02T12:00:00Z";
  expect(isOldScene({ scene_at: "2026-01-01T23:00:00Z", server_time })).toBe(true);
  expect(isOldScene({ scene_at: "2026-01-02T08:00:00Z", server_time })).toBe(false);
  expect(isOldScene({ scene_at: null, server_time })).toBe(false);
});
