import { describe, expect, it } from "vitest";

import { CAST_SCENE_KEYS } from "@/lib/cast/scenes";
import { TEMPLATE_DOCUMENT } from "@/lib/cast/template";

/** What a viewer looks for at any moment: the score, the clock of a turn, the timer of the break. */
const NEVER_COVERED = /\{(score_[ab]|result_score|turn_time(_[ab])?|draft_time|timer)\}/;

describe.each(CAST_SCENE_KEYS)("the platform's scene %s", (scene) => {
  const { layers } = TEMPLATE_DOCUMENT.scenes[scene];
  const plate = layers.find(({ type }) => type === "banner")!;

  it("has a plate that covers no score and no clock, and nothing covers it", () => {
    const covered = layers.filter(
      (layer) =>
        layer.type === "text" &&
        NEVER_COVERED.test(layer.text) &&
        layer.x < plate.x + plate.w &&
        plate.x < layer.x + layer.w &&
        layer.y < plate.y + plate.h &&
        plate.y < layer.y + layer.h
    );
    expect(covered.map(({ id }) => id)).toEqual([]);
    expect(layers.at(-1)).toBe(plate);
  });

  it("is made of whole numbers: the server refuses a style for a single fraction", () => {
    const numbers = layers.flatMap((layer) => [
      layer.x,
      layer.y,
      layer.w,
      layer.h,
      ...("style" in layer ? [layer.style.size, layer.style.weight, layer.style.spacing] : [])
    ]);
    expect(numbers.filter((value) => !Number.isInteger(value))).toEqual([]);
  });
});
