/**
 * A community's broadcast in OBS: what is on air, and the style documents its
 * scenes are drawn from.
 *
 * Mirrors `stream-service`'s `schemas/cast.py` and `schemas/cast_style.py`.
 * Written by hand rather than aliased from the generated API types because the
 * renderer and the editor switch over `CastLayer["type"]`, and the generated
 * union marks every defaulted field optional.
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
export interface CastMark {
  position: number;
  /** Tournament team id (`EncounterTeam.team_id`) of the map's winner. */
  team_id: number;
}

/** What the caster tells the teams of a picked match: he is in their game lobby, or they start without him. */
export type CastLobbyState = "joined" | "released";

/** Somebody who casts, as the scenes name him. */
export interface CastCaster {
  name: string;
  avatar_url: string | null;
}

/** The plate over the scenes, on screen until `until`. */
export interface CastBanner {
  /** Another plate is another id, even with the same words. */
  id: number;
  /** What the caster put there, or the player of a kill streak. */
  title: string;
  detail: string | null;
  /** A kill streak: the scene writes the line about it itself, in its own language. */
  kills: number | null;
  seconds: number | null;
  /** Tournament team id of the team it is about. */
  team_id: number | null;
  /** Catalog id of the hero on the portrait. */
  character_id: number | null;
  until: string;
}

/** Public, and the payload of `cast.updated` on `workspace:{id}:cast`. */
export interface CastState {
  workspace_id: number;
  /** 0 until a caster uses the panel. The highest one wins, whatever arrives last. */
  revision: number;
  tournament_id: number | null;
  encounter_id: number | null;
  next_encounter_id: number | null;
  /** The scene last asked for; `null` once the caster took everything off the screen. */
  scene: CastSceneKey | null;
  /** Number of the last scene request; asking for the same scene twice is two requests. */
  scene_command: number;
  scene_at: string | null;
  pause_until: string | null;
  swapped: boolean;
  marks: CastMark[];
  /** The caster's answer to the teams on air, and to the next ones; `null`: they wait for him. `casterCall` reads it. */
  lobby: CastLobbyState | null;
  next_lobby: CastLobbyState | null;
  /** When they stop waiting by themselves; for the next match it counts only while nothing is on air. */
  wait_until: string | null;
  /** The caster makes the game lobby and invites the teams, not the other way round. */
  caster_hosts: boolean;
  banner: CastBanner | null;
  /** Who casts now, in the order they are shown. At most four. */
  casters: CastCaster[];
  /** Grows with every request to save OBS's replay buffer. */
  replay_command: number;
  /** The theme the tournament wears as it is; it has no style of its own then. */
  theme: CastThemeKey | null;
  /** `null` is the theme, and without one the platform's template. */
  style_id: number | null;
  style_revision: number | null;
  /** The server's clock when it answered: a broadcasting PC's own may be minutes off. */
  server_time: string;
}

export interface CastObsReport {
  /** The current scene, when it is one of ours. */
  scene: CastSceneKey | null;
  /** Which of our scenes this OBS has. */
  scenes: CastSceneKey[];
  streaming: boolean;
  /** The replay buffer is on, so a moment is saved on the caster's disk. */
  replay: boolean;
  /** Page permission level obs-browser granted (0..5); switching scenes needs 4. */
  level: number;
  /** One layer with every scene in it: it changes them itself, whatever OBS lets it do. */
  live: boolean;
}

/** Payload of `cast.obs` on `workspace:{id}:cast`. */
export interface CastObs extends CastObsReport {
  seen_at: string;
}

/** One player the caster invites to the lobby he makes. */
export interface CastLobbyPlayer {
  team_id: number;
  name: string;
  /** `null` when the player has linked no Battle.net account. */
  battletag: string | null;
}

/** Somebody of the community who may run its broadcast. */
export interface CastCrewMember extends CastCaster {
  user_id: number;
}

export interface CastControl {
  state: CastState;
  /** `null` when no scene page has reported for a minute. */
  obs: CastObs | null;
  /** Whom the teams of a picked match are told to invite. */
  invite_tag: string | null;
  /** The matches of this tournament that have been on air, in that order. */
  aired: number[];
  /** Both rosters of the match on air, else of the next one; empty unless the caster makes the lobby himself. */
  players: CastLobbyPlayer[];
  /** Whom the caster can name as casting. */
  crew: CastCrewMember[];
}

/** One press of a panel button: only the fields that are sent change, `null` clears. */
export interface CastUpdate {
  tournament_id?: number | null;
  next_encounter_id?: number | null;
  encounter_id?: number | null;
  /** The match that was on air when the caster pressed: another one there by now answers 409. */
  seen_encounter_id?: number | null;
  /** `null` takes the scene off the screen of the one layer. */
  scene?: CastSceneKey | null;
  /** 0 ends the break. */
  pause_minutes?: number;
  /** When the clock runs out, where the moment is known: the start of the first match. Instead of `pause_minutes`. */
  pause_until?: string;
  /** Who casts from now on; an empty list is nobody. A guest without an account is only a name. */
  casters?: ({ user_id: number } | { name: string })[];
  swapped?: boolean;
  /** `team_id: null` takes the mark back. `encounter_id` is the match the caster sees: a late press answers 409. */
  mark?: { encounter_id: number; position: number; team_id: number | null };
  /** The answer to the teams of a picked match; `state: null` takes it back. */
  lobby?: { encounter_id: number; state: CastLobbyState | null };
  invite_tag?: string | null;
  caster_hosts?: boolean;
  /** Puts a plate over the scenes for a few seconds; `null` takes it off at once. */
  banner?: Partial<Pick<CastBanner, "detail" | "team_id" | "character_id">> & Pick<CastBanner, "title"> | null;
  /** Remembers this second of the match on air and has OBS save its replay buffer. */
  moment?: { encounter_id: number };
}

/** Where the map in play stands. Pairs are `team`, then `opponents`. */
export interface CastLiveState {
  /** Match time of the log's last row, in seconds. */
  time: number;
  /** 0 before the first one. */
  round: number;
  finished: boolean;
  score: [number, number];
  /** Without those of one's own team. */
  kills: [number, number];
  /** Players with a full ultimate. */
  ready: string[];
  /** The last 8 kills, the newest one last. */
  feed: { at: number; player: string; victim: string }[];
}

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
export interface TournamentCast {
  encounter_id: number | null;
  next_encounter_id: number | null;
}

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

export interface CastBox {
  fill: CastColor | null;
  /** The second stop turns the fill into a gradient along `angle` (CSS degrees). */
  fill_to: CastColor | null;
  angle: number;
  radius: number;
  /** Which sides follow the site's `/` diagonal: one unit across for every five down. */
  lean: "none" | "left" | "right" | "both";
  /** The side the layer dissolves towards, over `fade_size` percent of its width or height. */
  fade: "none" | "left" | "right" | "top" | "bottom";
  fade_size: number;
  /** The layer stands on a glossy floor: a fading reflection under it. */
  mirror: boolean;
}

export interface CastTextStyle {
  font: CastFont;
  size: number;
  weight: 400 | 600 | 700 | 900;
  color: CastColor;
  align: "left" | "center" | "right";
  uppercase: boolean;
  /** Letter spacing in pixels. */
  spacing: number;
  lean: boolean;
  shadow: boolean;
  /** A halo in the event's colour. */
  glow: boolean;
  /** What happens to a value that is wider than its box. */
  fit: "shrink" | "cut";
}

interface CastLayerBase {
  id: string;
  name: string | null;
  x: number;
  y: number;
  w: number;
  h: number;
  opacity: number;
  hidden: boolean;
  /** Editor only: a locked layer is not picked up by the mouse. */
  locked: boolean;
  box: CastBox;
}

interface CastImageBase extends CastLayerBase {
  fit: "cover" | "contain";
  /** Which part of a cropped picture stays visible, in percent. */
  focus_x: number;
  focus_y: number;
  gray: boolean;
  flip: boolean;
}

export interface CastTextLayer extends CastLayerBase {
  type: "text";
  /** `{placeholders}` are filled from the match on air (`@/lib/cast/placeholders`). */
  text: string;
  wrap: boolean;
  style: CastTextStyle;
}

export interface CastShapeLayer extends CastLayerBase {
  type: "shape";
}

export interface CastMediaLayer extends CastImageBase {
  type: "media";
  asset_id: number;
}

/**
 * A picture the platform already has. `hero_*` is the captain's most played
 * hero, `result_map` the map the results are about, `pick_hero_*` the two most
 * played heroes of the player just drafted and `pick_role` his role.
 */
export type CastPictureSource =
  | "cover"
  | "tournament_logo"
  | "community_logo"
  | "map"
  | "hero_a"
  | "hero_b"
  | "team_a"
  | "team_b"
  | "result_map"
  | "pick_hero_1"
  | "pick_hero_2"
  | "pick_role";

export interface CastPictureLayer extends CastImageBase {
  type: "picture";
  source: CastPictureSource;
}

/** Heroes one side banned on the current map. */
export interface CastBansLayer extends CastLayerBase {
  type: "bans";
  side: CastSide;
  gap: number;
  lean: boolean;
  /** The strike through a banned portrait. */
  color: CastColor;
}

/** The series as a strip of maps, each coloured by its winner. */
export interface CastSeriesLayer extends CastLayerBase {
  type: "series";
  gap: number;
  lean: boolean;
  style: CastTextStyle;
}

export interface CastRosterLayer extends CastLayerBase {
  type: "roster";
  side: CastSide;
  /** A row per player, or a portrait of his hero for each: side by side, or cut along the diagonal. */
  look: "rows" | "tiles" | "slants";
  /** Between the portraits. */
  gap: number;
  /** Behind a name under a portrait; `null` for none. */
  row: CastColor | null;
  /** Portraits as a black and white print. */
  gray: boolean;
  style: CastTextStyle;
  captain_color: CastColor;
  show_role: boolean;
  show_rank: boolean;
  show_heroes: boolean;
}

/** Every map of the series with its score and both sides' bans. */
export interface CastBoardLayer extends CastLayerBase {
  type: "board";
  gap: number;
  lean: boolean;
  style: CastTextStyle;
}

/**
 * The stage of the match on air: the site's own bracket, or its table when the
 * stage has no bracket. A table row takes its look from the same fields.
 */
export interface CastBracketLayer extends CastLayerBase {
  type: "bracket";
  /** Names and scores. `size` is measured on a card of the site's size, before the bracket is scaled to its box. */
  style: CastTextStyle;
  /** Fill of a match card. */
  card: CastColor;
  /** An uploaded picture over that fill, and the one the match on air wears instead of its teams' colours. */
  card_asset_id: number | null;
  live_asset_id: number | null;
  /** Names and scores on that second picture; without it the match on air is written in dark or white by itself. */
  live_color: CastColor;
  /** The strip with the match's number; `null` hides it. */
  strip: CastColor | null;
  /** Behind a score, and behind the winner's. */
  score: CastColor;
  winner: CastColor;
  /** Opacity of the team that lost, 0..1. */
  loser_opacity: number;
  /** The line under the teams: "Bo3", "Third place". */
  footer: boolean;
  /** Lines between the matches. */
  lines: CastColor;
  /** Draw the way of the two teams on air in their colours. */
  paths: boolean;
  /** Behind the names of the rounds; `null` hides them. */
  rounds: CastColor | null;
  /** The names of the rounds: they stand on the scene, not on a card. */
  rounds_color: CastColor;
}

export interface CastSponsorsLayer extends CastLayerBase {
  type: "sponsors";
  gap: number;
  align: "left" | "center" | "right";
}

/** The plate the caster or the log puts over a scene for a few seconds. Empty the rest of the time. */
export interface CastBannerLayer extends CastLayerBase {
  type: "banner";
  /** The title; the line under it is a little over half its size. */
  style: CastTextStyle;
  /**
   * `null` is the colour of the team the plate is about (`event` without one),
   * with the text dark or white by itself. A fill of its own is written on in
   * `style.color`.
   */
  fill: CastColor | null;
}

/**
 * The players of the last map, the winners first. Without its log, the maps of
 * the series with their scores; after the final, the champion's roster.
 */
export interface CastResultLayer extends CastLayerBase {
  type: "result";
  gap: number;
  style: CastTextStyle;
  /** Behind a player; the best one stands on `focus`. */
  row: CastColor;
}

/** The best player of the last map: a portrait and what he did. Nothing without the map's log. */
export interface CastMvpLayer extends CastLayerBase {
  type: "mvp";
  /** The player's name; the lines under it are smaller. */
  style: CastTextStyle;
  /** `null` is the colour of his team, written on in dark or white by itself. */
  fill: CastColor | null;
}

/** The latest picks of the draft, the newest at the top. */
export interface CastPicksLayer extends CastLayerBase {
  type: "picks";
  rows: number;
  gap: number;
  style: CastTextStyle;
  row: CastColor;
}

/** Who casts, a frame for each: the avatar until somebody puts a camera over it in OBS. */
export interface CastCastersLayer extends CastLayerBase {
  type: "casters";
  look: "frames" | "print" | "slants";
  gap: number;
  /** The name. */
  style: CastTextStyle;
  /** Behind the name; `null` for none. */
  row: CastColor | null;
}

/** Every team of the tournament with its players. What does not fit comes page after page. */
export interface CastTeamsLayer extends CastLayerBase {
  type: "teams";
  /** Cards with a row per player, large names with the players in a line, hanging flags, or the names alone in a running line. */
  look: "cards" | "list" | "flags" | "ticker";
  gap: number;
  /** The team's name. */
  style: CastTextStyle;
  /** Behind a player on a card, the flag itself, or the line over a name of the list; `null` for none. */
  row: CastColor | null;
  /** The players' names. */
  row_color: CastColor;
}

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
export type CastBackdrop =
  | "sun"
  | "dusk"
  | "dots"
  | "dots-ink"
  | "dots-paper"
  | "dots-split"
  | "beams"
  | "beams-teams";

export interface CastScene {
  /** `null` leaves the scene see-through, so the game stays visible under it. */
  background: CastColor | null;
  /** Over the background, which is all there is where the graphics card cannot draw it. */
  backdrop: CastBackdrop | null;
  /** Bottom to top. */
  layers: CastLayer[];
}

/**
 * The three colours the shades are made of, as `#rrggbb`. `null` picks one from
 * the match: a side takes the colour of its captain's hero, the event the
 * community's brand colour.
 */
export interface CastColors {
  a: string | null;
  b: string | null;
  event: string | null;
}

/** How OBS gets from one scene to the next: two doors in the event's colour, or the community's own video. */
export interface CastTransition {
  /** A picture for the middle of the doors, or a video that is the whole transition; `null` is the community's logo. */
  asset_id: number | null;
  /** When OBS changes the scene under such a video, in milliseconds from its start. */
  switch_ms: number;
}

export interface CastStyleDocument {
  version: 1;
  /** Whose scenes a style without its own wears, and whose transition; `null` is the platform's sample. */
  theme: CastThemeKey | null;
  colors: CastColors;
  /** Whatever changes on a scene moves into place instead of being swapped at once. */
  motion: boolean;
  transition: CastTransition;
  scenes: Record<CastSceneKey, CastScene>;
}

/** As the server keeps it: without the scenes it takes from its theme as they are. `completeDocument` fills them in. */
export type StoredCastStyleDocument = Omit<CastStyleDocument, "theme" | "motion" | "transition" | "scenes"> & {
  theme?: CastThemeKey | null;
  motion?: boolean;
  transition?: CastTransition;
  scenes: Partial<Record<CastSceneKey, CastScene | null>>;
};

export type CastAssetKind = "image" | "video" | "font";

export interface CastAsset {
  id: number;
  kind: CastAssetKind;
  name: string;
  url: string;
  content_type: string;
  size_bytes: number;
  created_at: string;
}

export interface CastStyle {
  /** 0 for a theme a tournament wears as it is: nobody saved it. */
  id: number;
  workspace_id: number;
  name: string;
  revision: number;
  document: CastStyleDocument;
  /** The uploaded files the document uses. */
  assets: CastAsset[];
}

export interface CastStyleSummary {
  id: number;
  name: string;
  revision: number;
  updated_at: string;
  /** Tournaments this style was chosen for, newest first. */
  tournaments: { id: number; name: string }[];
  /** The style of the tournament the community's broadcast is set to. */
  on_air: boolean;
}

export interface CastTournamentStyle {
  /** `inherit` is the style of the community's previous tournament; `template` the platform's own look. */
  choice: "inherit" | "template" | "theme" | "style";
  /** The chosen style; `null` unless `choice` is `style`. */
  style_id: number | null;
  /** The chosen theme; `null` unless `choice` is `theme`. */
  theme: CastThemeKey | null;
  /** What the scenes render; both `null` is the platform's template. */
  effective_style_id: number | null;
  effective_theme: CastThemeKey | null;
}

export type CastTournamentStyleWrite =
  | { choice: "inherit" | "template" }
  | { choice: "theme"; theme: CastThemeKey }
  | { choice: "style"; style_id: number };
