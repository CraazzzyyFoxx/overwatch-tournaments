import { createLayer, NIGHT, picture, place, shape, text, TEXT_STYLE } from "@/lib/cast/layer-factory";
import type { CastScene } from "@/types/cast.types";

/** The platform's “Results”: who won on the left, the players of the map on the right. */
export const RESULT: CastScene = {
  background: NIGHT,
  backdrop: null,
  layers: [
    // The map in the winner's colour. It carries the lower half by itself while there is no best player to stand there.
    shape("field", [0, 0, 900, 1080], { fill: "focus-fill" }),
    picture("map", "result_map", [0, 0, 900, 1080], {}, { gray: true, opacity: 0.6, focus_x: 42 }),
    shape("top", [0, 0, 900, 620], { fill: "focus-plate", fill_to: "transparent", angle: 180 }, { opacity: 0.6 }),
    shape("floor", [0, 540, 900, 540], { fill: "transparent", fill_to: "focus-plate", angle: 180 }, { opacity: 0.75 }),
    shape("edge", [560, 0, 340, 1080], { fill: "transparent", fill_to: NIGHT }),
    text("title", "{result_title}", [60, 52, 780, 52], "#ffffffd9", { size: 36, weight: 600 }),
    text("winner", "{winner}", [56, 104, 784, 136], "#ffffff", { size: 124, weight: 900, spacing: -4 }),
    text("score", "{result_score}", [56, 236, 784, 214], "#ffffff", { size: 210, weight: 900, spacing: -8 }),
    createLayer("mvp", {
      id: "mvp",
      ...place([60, 600, 780, 420]),
      style: { ...TEXT_STYLE, size: 78, weight: 900, spacing: -3 }
    }),
    createLayer("result", {
      id: "result",
      ...place([900, 50, 960, 930]),
      style: { ...TEXT_STYLE, size: 34, weight: 600 }
    })
  ]
};
