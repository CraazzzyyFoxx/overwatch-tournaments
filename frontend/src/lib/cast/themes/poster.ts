import { bans, createLayer, picture, place, right, shape, text, TEXT_STYLE, type Rect } from "@/lib/cast/layer-factory";
import type { CastScene, CastSceneKey, CastTextLayer, CastTextStyle } from "@/types/cast.types";

/** Two colours and paper: the event's, a black that is not quite black, and white. */
const INK = "#0d0d10";
const PAPER = "#f4f4f6";
const WHITE = "#ffffff";

const SLIM = { font: "slim", weight: 900, uppercase: true } as const;
const center = { align: "center" } as const;
/**
 * Letters as large as the scene lets them be. `rect` is where the capitals
 * stand; a line of text is taller than they are, so the box is made for it.
 */
const slim = (
  id: string,
  value: string,
  [x, y, w, h]: Rect,
  color: CastTextStyle["color"],
  style: Partial<CastTextStyle> = {},
  rest: Partial<CastTextLayer> = {}
) => {
  const size = Math.round(h / 0.655);
  const rect: Rect = [x, Math.round(y + h / 2 - size / 2), w, size];
  return text(id, value, rect, color, { ...SLIM, size, spacing: -Math.round(size / 90), ...style }, rest);
};
const plain = (id: string, value: string, rect: Rect, size: number, color: CastTextStyle["color"], style: Partial<CastTextStyle> = {}) =>
  text(id, value, rect, color, { size, weight: 600, ...style });

const banner = (rect: Rect, align: CastTextStyle["align"] = "left") =>
  createLayer("banner", {
    id: "banner",
    ...place(rect),
    fill: WHITE,
    style: { ...TEXT_STYLE, ...SLIM, size: 104, color: INK, align }
  });

/** The names of all the teams run along the bottom edge. */
const ticker = createLayer("teams", {
  id: "ticker",
  look: "ticker",
  ...place([0, 976, 1920, 104]),
  row: null,
  style: { ...TEXT_STYLE, ...SLIM, size: 74, color: WHITE },
  box: shape("ticker", [0, 976, 1920, 104], { fill: INK }).box
});

/** A clock that fills the scene, over it what it counts to. */
const clock = (title: string, value: string, label: string): CastScene => ({
  background: "event-fill",
  backdrop: "dots",
  layers: [
    slim("title", title, [102, 88, 820, 98], INK, center, { box: shape("title", [0, 0, 1, 1], { fill: WHITE }).box }),
    plain("next-label", label, [990, 56, 860, 46], 36, "event-ink", right),
    slim("next", "{next_pair}", [990, 122, 860, 66], "event-ink", right),
    picture("logo", "community_logo", [1718, 224, 132, 132]),
    slim("timer", value, [36, 386, 1848, 590], "event-ink"),
    ticker,
    // Over the title: the clock takes all the rest.
    banner([0, 40, 1200, 186])
  ]
});

const CASTERS: CastScene = {
  background: INK,
  backdrop: "dots-ink",
  layers: [
    slim("title", "{casters_title}", [56, 50, 1808, 360], "event-fill", center),
    createLayer("casters", {
      id: "casters",
      look: "print",
      ...place([240, 330, 1440, 560]),
      gap: 90,
      row: "event-fill",
      style: { ...TEXT_STYLE, ...SLIM, size: 150, color: "event-ink" }
    }),
    plain("next", "{next_label}: {next_pair}", [610, 984, 1240, 50], 36, WHITE, right),
    banner([0, 860, 1200, 190])
  ]
};

const TEAMS: CastScene = {
  background: PAPER,
  backdrop: "dots-paper",
  layers: [
    slim("title", "{teams_title}", [70, 60, 860, 78], INK),
    slim("tournament", "{tournament}", [990, 60, 860, 78], "event-dark", right),
    createLayer("teams", {
      id: "teams",
      look: "list",
      ...place([70, 168, 1780, 890]),
      gap: 60,
      row: INK,
      row_color: INK,
      style: { ...TEXT_STYLE, ...SLIM, size: 150, color: INK }
    }),
    banner([0, 860, 1200, 190])
  ]
};

const roster = (side: "a" | "b", x: number) =>
  createLayer("roster", {
    id: `roster-${side}`,
    side,
    look: "tiles",
    ...place([x, 404, 868, 276]),
    gap: 12,
    gray: true,
    show_role: false,
    row: INK,
    captain_color: WHITE,
    style: { ...TEXT_STYLE, ...SLIM, size: 36 }
  });

const ROSTERS: CastScene = {
  background: "event-fill",
  backdrop: "dots-split",
  layers: [
    slim("name-a", "{team_a}", [66, 64, 1180, 308], "event-ink", {}, { wrap: true }),
    shape("score-back-a", [1280, 44, 260, 348], { fill: INK }),
    slim("score-a", "{score_a}", [1280, 84, 260, 268], WHITE, center),
    slim("round", "{round}", [1580, 60, 270, 46], "event-ink", right),
    plain("format", "{format}", [1580, 122, 270, 40], 30, "event-ink", right),
    roster("a", 70),
    roster("b", 982),
    slim("name-b", "{team_b}", [320, 716, 1220, 308], WHITE, right, { wrap: true }),
    shape("score-back-b", [1590, 696, 260, 348], { fill: "event-fill" }),
    slim("score-b", "{score_b}", [1590, 736, 260, 268], "event-ink", center),
    banner([0, 860, 1200, 190])
  ]
};

const MATCH: CastScene = {
  background: null,
  backdrop: null,
  layers: [
    shape("bar", [548, 0, 824, 110], { fill: INK }),
    shape("back-a", [0, 0, 440, 110], { fill: WHITE }),
    shape("back-b", [1480, 0, 440, 110], { fill: WHITE }),
    shape("score-back-a", [440, 0, 116, 110], { fill: "event-fill" }),
    shape("score-back-b", [1364, 0, 116, 110], { fill: "event-fill" }),
    slim("name-a", "{team_a}", [40, 21, 380, 68], INK),
    slim("score-a", "{score_a}", [440, 18, 116, 74], "event-ink", center),
    bans("bans-a", "a", [568, 11, 124, 88]),
    createLayer("series", {
      id: "maps",
      ...place([704, 0, 512, 66]),
      gap: 3,
      style: { ...TEXT_STYLE, ...SLIM, size: 40 }
    }),
    slim("info", "{round}, {format}", [716, 78, 488, 22], "#ffffffd0", center),
    bans("bans-b", "b", [1228, 11, 124, 88]),
    slim("score-b", "{score_b}", [1364, 18, 116, 74], "event-ink", center),
    slim("name-b", "{team_b}", [1500, 21, 380, 68], INK, right),
    banner([0, 810, 1200, 190])
  ]
};

const BANS: CastScene = {
  background: INK,
  backdrop: "dots-ink",
  layers: [
    slim("name-a", "{team_a}", [70, 46, 600, 112], WHITE),
    slim("name-b", "{team_b}", [1250, 46, 600, 112], WHITE, right),
    shape("score-back", [710, 26, 500, 152], { fill: "event-fill" }),
    slim("score-a", "{score_a}", [710, 46, 210, 112], "event-ink", right),
    slim("colon", ":", [920, 46, 80, 112], "event-ink", center),
    slim("score-b", "{score_b}", [1000, 46, 210, 112], "event-ink"),
    createLayer("board", {
      id: "maps",
      ...place([70, 208, 1780, 640]),
      gap: 12,
      style: { ...TEXT_STYLE, ...SLIM, size: 46 }
    }),
    slim("time-a", "{turn_time_a}", [70, 906, 260, 92], "event"),
    slim("turn-a", "{turn_a}", [350, 926, 590, 52], WHITE),
    slim("last-a", "{last_a}", [70, 926, 760, 46], "#ffffffb3"),
    slim("time-b", "{turn_time_b}", [1590, 906, 260, 92], "event", right),
    slim("turn-b", "{turn_b}", [980, 926, 590, 52], WHITE, right),
    slim("last-b", "{last_b}", [1090, 926, 760, 46], "#ffffffb3", right),
    // Between the clocks of the two sides.
    banner([350, 866, 1220, 184])
  ]
};

const RESULT: CastScene = {
  background: "event-fill",
  backdrop: "dots-split",
  layers: [
    plain("title", "{result_title}", [70, 54, 860, 46], 36, "event-ink"),
    slim("winner", "{winner}", [66, 124, 830, 190], "event-ink"),
    shape("score-back", [70, 352, 520, 210], { fill: INK }),
    slim("score", "{result_score}", [70, 382, 520, 150], WHITE, center),
    createLayer("mvp", {
      id: "mvp",
      ...place([70, 610, 780, 400]),
      fill: WHITE,
      style: { ...TEXT_STYLE, ...SLIM, size: 104, color: INK }
    }),
    shape("table", [910, 0, 1010, 1080], { fill: INK }),
    createLayer("result", {
      id: "result",
      ...place([946, 56, 920, 960]),
      row: "#ffffff17",
      style: { ...TEXT_STYLE, size: 33, weight: 600 }
    }),
    banner([0, 860, 910, 190])
  ]
};

const BRACKET: CastScene = {
  background: PAPER,
  backdrop: "dots-paper",
  layers: [
    slim("tournament", "{tournament}", [70, 48, 1200, 84], INK),
    plain("stage", "{stage}", [70, 146, 1200, 40], 30, INK),
    // Lies over the tournament's own top while a match is on air.
    shape("half-a", [0, 0, 960, 200], { fill: "a-fill" }),
    shape("half-b", [960, 0, 960, 200], { fill: "b-plate" }),
    slim("name-a", "{team_a}", [70, 44, 640, 100], "a-ink"),
    slim("score-a", "{score_a}", [730, 34, 190, 130], "a-ink", right),
    slim("name-b", "{team_b}", [1210, 44, 640, 100], WHITE, right),
    slim("score-b", "{score_b}", [1000, 34, 190, 130], WHITE),
    plain("event", "{tournament}", [70, 154, 640, 34], 26, "a-ink"),
    plain("round", "{round}, {format}", [1210, 154, 640, 34], 26, "b-body", right),
    createLayer("bracket", {
      id: "bracket",
      ...place([60, 226, 1800, 820]),
      card: INK,
      strip: null,
      winner: "event-fill",
      lines: "#0d0d1099",
      rounds_color: INK
    }),
    banner([0, 860, 1200, 190])
  ]
};

const DRAFT: CastScene = {
  background: INK,
  backdrop: "dots-ink",
  layers: [
    picture("hero-1", "pick_hero_1", [70, 60, 500, 500], shape("h", [0, 0, 1, 1], { fill: WHITE }).box, { gray: true, focus_y: 10 }),
    picture("hero-2", "pick_hero_2", [582, 60, 500, 500], shape("h", [0, 0, 1, 1], { fill: "event-fill" }).box, { gray: true, focus_y: 10 }),
    slim("first", "{draft_first}", [66, 700, 1060, 130], WHITE),
    slim("by", "{draft_by}", [70, 606, 1060, 56], "event"),
    slim("player", "{draft_player}", [66, 700, 1060, 190], WHITE),
    picture("role-icon", "pick_role", [70, 936, 54, 54], {}, { fit: "contain" }),
    plain("role", "{draft_role}", [146, 930, 980, 64], 42, WHITE, { weight: 700 }),
    plain("fact", "{draft_fact}", [70, 1002, 1060, 44], 32, "#ffffffb3"),
    slim("title", "{draft_title}", [1200, 66, 650, 38], WHITE),
    plain("list", "{draft_list}", [1200, 122, 650, 40], 28, "#ffffffb3"),
    // Not see-through: the dots would shine into the small print.
    createLayer("picks", { id: "picks", ...place([1200, 184, 650, 540]), row: "#232326" }),
    text("turn-plate", "{draft_turn}", [1200, 760, 650, 260], "transparent", {}, { box: shape("t", [0, 0, 1, 1], { fill: "event-fill" }).box }),
    slim("turn", "{draft_turn}", [1234, 792, 582, 38], "event-ink"),
    slim("time", "{draft_time}", [1230, 858, 590, 130], "event-ink"),
    banner([0, 860, 1130, 190])
  ]
};

export const POSTER: Record<CastSceneKey, CastScene> = {
  match: MATCH,
  rosters: ROSTERS,
  bans: BANS,
  result: RESULT,
  bracket: BRACKET,
  draft: DRAFT,
  casters: CASTERS,
  teams: TEAMS,
  soon: clock("{soon}", "{countdown}", "{first_label}"),
  pause: clock("{back_in}", "{timer}", "{next_label}")
};
