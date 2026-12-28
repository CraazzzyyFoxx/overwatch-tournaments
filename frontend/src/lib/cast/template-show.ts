import { createLayer, NIGHT, picture, place, right, shape, text, TEXT_STYLE } from "@/lib/cast/layer-factory";
import type { CastScene } from "@/types/cast.types";

/** The platform's scenes around the matches: before the first one, who casts, and who plays. */

export const SOON: CastScene = {
  background: "event-plate",
  backdrop: null,
  layers: [
    shape("side", [700, 0, 1220, 1080], { fill: "event-dark", lean: "left" }),
    picture("cover", "cover", [700, 0, 1220, 1080], { lean: "left" }, { focus_x: 62 }),
    shape("stripe", [676, 0, 240, 1080], { fill: "event", lean: "both" }),
    picture("logo", "community_logo", [80, 72, 84, 84], { radius: 20 }),
    text("tournament", "{tournament}", [190, 88, 620, 54], "event-body", { size: 42, weight: 600 }),
    text("title", "{soon}", [80, 296, 720, 90], "event", { size: 84, weight: 900, spacing: -3 }),
    text("timer", "{countdown}", [70, 360, 660, 344], "event", { size: 270, weight: 900, spacing: -14 }),
    text("next-label", "{first_label}", [80, 764, 600, 46], "event-soft", { size: 36, weight: 600 }),
    text("next-team-a", "{next_team_a}", [80, 816, 590, 74], "event", { size: 66, weight: 900, spacing: -2 }),
    text("next-team-b", "{next_team_b}", [80, 890, 590, 74], "event", { size: 66, weight: 900, spacing: -2 })
  ]
};

export const CASTERS: CastScene = {
  background: NIGHT,
  backdrop: null,
  layers: [
    shape("light", [0, 0, 1920, 1080], { fill: "event-plate", fill_to: NIGHT, angle: 180 }),
    picture("logo", "community_logo", [80, 64, 84, 84], { radius: 20 }),
    text("title", "{casters_title}", [190, 60, 1000, 92], "#ffffff", { size: 76, weight: 900, spacing: -2 }),
    text("tournament", "{tournament}", [1200, 78, 640, 56], "event-body", { size: 42, weight: 600, ...right }),
    createLayer("casters", {
      id: "casters",
      ...place([130, 220, 1660, 600]),
      gap: 40,
      row: "event-plate",
      style: { ...TEXT_STYLE, size: 48, weight: 900, spacing: -1 }
    }),
    text("next", "{next_label}: {next_pair}", [80, 916, 1760, 60], "event-body", { size: 44, weight: 600, align: "center" })
  ]
};

export const TEAMS: CastScene = {
  background: NIGHT,
  backdrop: null,
  layers: [
    shape("light", [0, 0, 1920, 1080], { fill: "event-plate", fill_to: NIGHT, angle: 180 }),
    picture("logo", "tournament_logo", [80, 56, 84, 84], { radius: 18 }),
    text("title", "{teams_title}", [190, 52, 900, 92], "#ffffff", { size: 76, weight: 900, spacing: -2 }),
    text("tournament", "{tournament}", [1100, 70, 740, 56], "event-body", { size: 42, weight: 600, ...right }),
    createLayer("teams", {
      id: "teams",
      ...place([80, 190, 1760, 820]),
      row_color: "#e7eaf1",
      style: { ...TEXT_STYLE, size: 32, weight: 900, spacing: -1, color: "event-body" }
    })
  ]
};
