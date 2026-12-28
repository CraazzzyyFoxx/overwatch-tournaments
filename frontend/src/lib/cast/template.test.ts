import { describe, expect, it } from "vitest";

import { CAST_SCENE_KEYS } from "@/lib/cast/scenes";
import { completeDocument, storedDocument, themeDocument } from "@/lib/cast/template";
import { CAST_THEME_KEYS } from "@/lib/cast/themes";

/** What a viewer looks for at any moment: the score, the clock of a turn, the timer of the break. */
const NEVER_COVERED = /\{(score_[ab]|result_score|turn_time(_[ab])?|draft_time|timer|countdown)\}/;

const SCENES = [null, ...CAST_THEME_KEYS].flatMap((theme) =>
  CAST_SCENE_KEYS.map((scene) => ({
    look: theme ?? "sample",
    scene,
    layers: themeDocument(theme).scenes[scene].layers
  }))
);

describe.each(SCENES)("the scene $scene of the $look", ({ layers }) => {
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

  it("is made of whole numbers and of layers with names of their own: the server refuses a style otherwise", () => {
    const numbers = layers.flatMap((layer) => [
      layer.x,
      layer.y,
      layer.w,
      layer.h,
      ...("gap" in layer ? [layer.gap] : []),
      ...("style" in layer ? [layer.style.size, layer.style.weight, layer.style.spacing] : [])
    ]);
    expect(numbers.filter((value) => !Number.isInteger(value))).toEqual([]);
    expect(new Set(layers.map(({ id }) => id)).size).toBe(layers.length);
  });
});

describe("a style made from a theme", () => {
  const made = themeDocument("arena");
  const changed = { ...made, scenes: { ...made.scenes, pause: { ...made.scenes.pause, background: "#000000" as const } } };

  it("is saved without the scenes nobody changed, and has them again when it is read", () => {
    const stored = storedDocument(changed);
    expect(CAST_SCENE_KEYS.filter((key) => stored.scenes[key] !== null)).toEqual(["pause"]);
    expect(completeDocument(stored)).toEqual(changed);
  });

  it("wears the platform's sample where it was saved before there were themes", () => {
    const { pause } = changed.scenes;
    const { scenes, theme } = completeDocument({ version: 1, colors: made.colors, scenes: { pause } });
    expect(theme).toBeNull();
    expect(scenes.pause).toBe(pause);
    expect(scenes.casters).toBe(themeDocument(null).scenes.casters);
  });
});
