import { createLayer, NIGHT, picture, place, shape, text } from "@/lib/cast/layer-factory";
import type { CastScene } from "@/types/cast.types";

/** Under a text, in the same words but unseen: a plate that is there only while the text is. */
const plate = (id: string, value: string, rect: Parameters<typeof text>[2]) =>
  text(id, value, rect, "transparent", {}, { box: shape(id, rect, { fill: "event" }).box });

/** The platform's “Draft”: the player just taken on the left, the latest picks and the clock on the right. */
export const DRAFT: CastScene = {
  background: NIGHT,
  backdrop: null,
  layers: [
    shape("back", [0, 0, 1200, 670], { fill: "focus-fill", fill_to: "focus-plate", angle: 180 }),
    shape("back-shade", [0, 0, 1200, 670], { fill: "focus-dark", fill_to: "focus-plate", angle: 180 }, { opacity: 0.55 }),
    shape("floor", [0, 670, 1200, 410], { fill: "focus-plate" }),
    picture("hero-1", "pick_hero_1", [0, 0, 600, 640], { fade: "bottom", fade_size: 47 }, { focus_y: 10 }),
    picture("hero-2", "pick_hero_2", [600, 0, 600, 640], { fade: "bottom", fade_size: 47 }, { focus_y: 10 }),
    text("first", "{draft_first}", [60, 664, 1080, 194], "#ffffff", { size: 96, weight: 900, spacing: -3 }),
    text("by", "{draft_by}", [60, 610, 1080, 58], "focus", { size: 46 }),
    text("player", "{draft_player}", [54, 664, 1086, 194], "#ffffff", { size: 176, weight: 900, spacing: -6 }),
    picture("role-icon", "pick_role", [60, 886, 56, 56], {}, { fit: "contain" }),
    text("role", "{draft_role}", [140, 884, 1000, 60], "#ffffff", { size: 46 }),
    text("fact", "{draft_fact}", [60, 964, 1080, 50], "focus-soft", { size: 38, weight: 600 }),
    text("title", "{draft_title}", [1260, 58, 600, 54], "#ffffff", { size: 40, weight: 900 }),
    text("list", "{draft_list}", [1260, 122, 600, 40], "#a3abba", { size: 28, weight: 600 }),
    createLayer("picks", { id: "picks", ...place([1260, 190, 600, 520]) }),
    plate("turn-plate", "{draft_turn}", [1260, 770, 600, 86]),
    plate("time-plate", "{draft_time}", [1260, 856, 600, 164]),
    text("turn", "{draft_turn}", [1288, 782, 544, 62], "event-plate", { size: 34 }),
    text("time", "{draft_time}", [1284, 844, 548, 160], "event-plate", { size: 150, weight: 900, spacing: -5 })
  ]
};
