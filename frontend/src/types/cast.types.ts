import type { Narrow, Schema } from "@/types/api";

/**
 * A community's broadcast in OBS: what is on air, and the style documents its
 * scenes are drawn from. The fields are documented in `stream-service`'s
 * `schemas/cast.py` and `schemas/cast_style.py`.
 */

/** In the order the panel and the editor list them. */
export type CastSceneKey =
  | "match"
  | "rosters"
  | "bans"
  | "result"
  | "bracket"
  | "draft"
  | "casters"
  | "teams"
  | "soon"
  | "pause";

/** A look the platform has ready for every scene. */
export type CastThemeKey = "sunset" | "poster" | "arena";

/** Side of the screen, not a team: `a` is left, `b` is right. */
export type CastSide = "a" | "b";

/** A map the caster scored before its official result exists. */
export type CastMark = Schema<"stream.CastMark">;

/** What the caster tells the teams of a picked match: he is in their game lobby, or they start without him. */
export type CastLobbyState = "joined" | "released";

/** Somebody who casts, as the scenes name him. */
export type CastCaster = Schema<"stream.CastCasterRead">;

/** The plate over the scenes, on screen until `until`. */
export type CastBanner = Schema<"stream.CastBannerRead">;

/** Public, and the payload of `cast.updated` on `workspace:{id}:cast`. */
export type CastState = Schema<"stream.CastStateRead">;

export type CastObsReport = Required<Schema<"stream.CastObsReport">>;

/** Payload of `cast.obs` on `workspace:{id}:cast`. */
export type CastObs = Schema<"stream.CastObsRead">;

/** One player the caster invites to the lobby he makes. */
export type CastLobbyPlayer = Schema<"stream.CastLobbyPlayerRead">;

/** Somebody of the community who may run its broadcast. */
export type CastCrewMember = Schema<"stream.CastCrewRead">;

export type CastControl = Schema<"stream.CastControlRead">;

/** One press of a panel button: only the fields that are sent change, `null` clears. */
export type CastUpdate = Narrow<
  Schema<"stream.CastUpdate">,
  { casters?: ({ user_id: number } | { name: string })[] }
>;

/** Where the map in play stands. Pairs are `team`, then `opponents`. */
export type CastLiveState = Schema<"stream.CastLiveState">;

/**
 * What the log of the map in play has just told, sent by the browser on the PC
 * that made the game lobby. Names are as the game writes them: a BattleTag
 * without its number. The server finds the team by its players.
 */
export type CastLiveReport = {
  /** The log's file name: one file is one map. */
  log: string;
  /** The map as the game names it: it says which map of the series this is. */
  map: string | null;
  /** Everybody on the side the report is about: the killer's team, the winners, or the first team of the log. */
  team: string[];
  /** Everybody on the other side. */
  opponents: string[];
} & (
  | {
      kills: {
        player: string;
        hero: string | null;
        count: number;
        /** Match time of the first kill, in seconds: what tells one streak from another. */
        at: number;
        /** From the first kill to the last. */
        seconds: number;
      };
      won?: false;
      state?: undefined;
    }
  /** The map is over. A draw is not reported: a mark cannot say it. */
  | { won: true; kills?: undefined; state?: undefined }
  /** For the match page, which shows it later: the only report of a match that is not on air. */
  | { state: CastLiveState; kills?: undefined; won?: undefined }
);

/** `cast` on the tournament's streams block: what the site marks as on air. */
export type TournamentCast = Schema<"stream.TournamentCastRead">;

// ── style document ────────────────────────────────────────────────────────

type CastShade = "" | "-body" | "-soft" | "-fill" | "-dark" | "-plate" | "-ink";

/**
 * `#rrggbb`, `#rrggbbaa` or a shade of one of the document's three colours.
 * `focus` is the team the scene is about: who won on "Results", who has just
 * picked on "Draft"; elsewhere it is `event`. `-ink` is dark or white, whatever
 * reads on the same colour's `-fill`.
 */
export type CastColor = `#${string}` | `${"a" | "b" | "event" | "focus"}${CastShade}` | "transparent";

/** A font of the site, one of the themes' (`wide`, `slim`: one weight each) or an uploaded one by asset id. */
export type CastFont = "onest" | "inter" | "wide" | "slim" | `asset:${number}`;

export type CastBox = Narrow<
  Schema<"stream.CastBox">,
  { fill: CastColor | null; fill_to: CastColor | null }
>;

export type CastTextStyle = Narrow<
  Schema<"stream.CastTextStyle">,
  { font: CastFont; color: CastColor }
>;

export type CastTextLayer = Narrow<
  Schema<"stream.CastTextLayer">,
  { box: CastBox; style: CastTextStyle }
>;

export type CastShapeLayer = Narrow<
  Schema<"stream.CastShapeLayer">,
  { box: CastBox }
>;

export type CastMediaLayer = Narrow<
  Schema<"stream.CastMediaLayer">,
  { box: CastBox }
>;

/**
 * A picture the platform already has. `hero_*` is the captain's most played
 * hero, `result_map` the map the results are about, `pick_hero_*` the two most
 * played heroes of the player just drafted and `pick_role` his role.
 */
export type CastPictureSource = CastPictureLayer["source"];

export type CastPictureLayer = Narrow<
  Schema<"stream.CastPictureLayer">,
  { box: CastBox }
>;

/** Heroes one side banned on the current map. */
export type CastBansLayer = Narrow<
  Schema<"stream.CastBansLayer">,
  { box: CastBox; color: CastColor }
>;

/** The series as a strip of maps, each coloured by its winner. */
export type CastSeriesLayer = Narrow<
  Schema<"stream.CastSeriesLayer">,
  { box: CastBox; style: CastTextStyle }
>;

export type CastRosterLayer = Narrow<
  Schema<"stream.CastRosterLayer">,
  { box: CastBox; style: CastTextStyle; row: CastColor | null; captain_color: CastColor }
>;

/** Every map of the series with its score and both sides' bans. */
export type CastBoardLayer = Narrow<
  Schema<"stream.CastBoardLayer">,
  { box: CastBox; style: CastTextStyle }
>;

/**
 * The stage of the match on air: the site's own bracket, or its table when the
 * stage has no bracket. A table row takes its look from the same fields.
 */
export type CastBracketLayer = Narrow<
  Schema<"stream.CastBracketLayer">,
  {
    box: CastBox;
    style: CastTextStyle;
    card: CastColor;
    live_color: CastColor;
    strip: CastColor | null;
    score: CastColor;
    winner: CastColor;
    lines: CastColor;
    rounds: CastColor | null;
    rounds_color: CastColor;
  }
>;

export type CastSponsorsLayer = Narrow<
  Schema<"stream.CastSponsorsLayer">,
  { box: CastBox }
>;

/** The plate the caster or the log puts over a scene for a few seconds. Empty the rest of the time. */
export type CastBannerLayer = Narrow<
  Schema<"stream.CastBannerLayer">,
  { box: CastBox; style: CastTextStyle; fill: CastColor | null }
>;

/**
 * The players of the last map, the winners first. Without its log, the maps of
 * the series with their scores; after the final, the champion's roster.
 */
export type CastResultLayer = Narrow<
  Schema<"stream.CastResultLayer">,
  { box: CastBox; style: CastTextStyle; row: CastColor }
>;

/** The best player of the last map: a portrait and what he did. Nothing without the map's log. */
export type CastMvpLayer = Narrow<
  Schema<"stream.CastMvpLayer">,
  { box: CastBox; style: CastTextStyle; fill: CastColor | null }
>;

/** The latest picks of the draft, the newest at the top. */
export type CastPicksLayer = Narrow<
  Schema<"stream.CastPicksLayer">,
  { box: CastBox; style: CastTextStyle; row: CastColor }
>;

/** Who casts, a frame for each: the avatar until somebody puts a camera over it in OBS. */
export type CastCastersLayer = Narrow<
  Schema<"stream.CastCastersLayer">,
  { box: CastBox; style: CastTextStyle; row: CastColor | null }
>;

/** Every team of the tournament with its players. What does not fit comes page after page. */
export type CastTeamsLayer = Narrow<
  Schema<"stream.CastTeamsLayer">,
  { box: CastBox; style: CastTextStyle; row: CastColor | null; row_color: CastColor }
>;

export type CastLayer =
  | CastTextLayer
  | CastShapeLayer
  | CastMediaLayer
  | CastPictureLayer
  | CastBansLayer
  | CastSeriesLayer
  | CastRosterLayer
  | CastBoardLayer
  | CastBracketLayer
  | CastSponsorsLayer
  | CastBannerLayer
  | CastResultLayer
  | CastMvpLayer
  | CastPicksLayer
  | CastCastersLayer
  | CastTeamsLayer;

/**
 * A background that moves, drawn by the graphics card in the scene's colours:
 * a sun behind smoke (`dusk` is a dimmer one, for a scene with much on it),
 * printed dots on the event's colour, on ink, on paper or from one into the
 * other, and stage lights, in the event's colour or a team's on each side.
 */
export type CastBackdrop = NonNullable<CastScene["backdrop"]>;

export type CastScene = Narrow<
  Schema<"stream.CastScene">,
  { background: CastColor | null; layers: CastLayer[] }
>;

/**
 * The three colours the shades are made of, as `#rrggbb`. `null` picks one from
 * the match: a side takes the colour of its captain's hero, the event the
 * community's brand colour.
 */
export type CastColors = Schema<"stream.CastColors">;

/** How OBS gets from one scene to the next: two doors in the event's colour, or the community's own video. */
export type CastTransition = Schema<"stream.CastTransition">;

export type CastStyleDocument = Narrow<
  Schema<"stream.CastStyleDocument">,
  { scenes: Record<CastSceneKey, CastScene> }
>;

/** As the server keeps it: without the scenes it takes from its theme as they are. `completeDocument` fills them in. */
export type StoredCastStyleDocument = Omit<CastStyleDocument, "theme" | "motion" | "transition" | "scenes"> & {
  theme?: CastThemeKey | null;
  motion?: boolean;
  transition?: CastTransition;
  scenes: Partial<Record<CastSceneKey, CastScene | null>>;
};

export type CastAssetKind = CastAsset["kind"];

export type CastAsset = Schema<"stream.CastAssetRead">;

export type CastStyle = Narrow<
  Schema<"stream.CastStyleRead">,
  { document: CastStyleDocument }
>;

export type CastStyleSummary = Schema<"stream.CastStyleSummaryRead">;

export type CastTournamentStyle = Schema<"stream.CastTournamentStyleRead">;

export type CastTournamentStyleWrite =
  | { choice: "inherit" | "template" }
  | { choice: "theme"; theme: CastThemeKey }
  | { choice: "style"; style_id: number };
