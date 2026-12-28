import { CAST_PLACEHOLDERS, type CastPlaceholder } from "@/lib/cast/placeholders";
import { CAST_SCENE_KEYS } from "@/lib/cast/scenes";
import type {
  CastAsset,
  CastLayer,
  CastPictureLayer,
  CastSceneKey,
  CastStyleDocument,
  CastTextLayer
} from "@/types/cast.types";

const TOKEN = /\{([a-z_]+)\}/g;

/** What a text layer that shows one thing says. */
export const DATA_TEXTS = {
  name_a: "{team_a}",
  name_b: "{team_b}",
  score_a: "{score_a}",
  score_b: "{score_b}",
  map_name: "{map}",
  turn: "{turn} {turn_time}",
  stage: "{round}, {format}",
  tournament_name: "{tournament}",
  timer: "{timer}",
  countdown: "{countdown}",
  next_match: "{next_team_a} – {next_team_b}",
  winner: "{winner}",
  result_title: "{result_title}",
  result_score: "{result_score}",
  draft_title: "{draft_title}",
  draft_player: "{draft_player}",
  draft_turn: "{draft_turn}",
  draft_timer: "{draft_time}"
} as const;

export const DATA_SOURCES = {
  logo_a: "team_a",
  logo_b: "team_b",
  hero_a: "hero_a",
  hero_b: "hero_b",
  map_picture: "map",
  cover: "cover",
  tournament_logo: "tournament_logo",
  community_logo: "community_logo",
  result_map: "result_map",
  pick_hero_1: "pick_hero_1",
  pick_hero_2: "pick_hero_2",
  pick_role: "pick_role"
} as const satisfies Record<string, CastPictureLayer["source"]>;

/** The things a layer can show. The words are `cast.layers.data.<key>`. */
export type DataKey =
  | keyof typeof DATA_TEXTS
  | keyof typeof DATA_SOURCES
  | "bans_a"
  | "bans_b"
  | "roster_a"
  | "roster_b"
  | "series"
  | "board"
  | "bracket"
  | "sponsors"
  | "shape"
  | "banner"
  | "result"
  | "mvp"
  | "picks"
  | "casters"
  | "teams";

const keyOf = <K extends string, V>(table: Record<K, V>, value: V) =>
  (Object.keys(table) as K[]).find((key) => table[key] === value);

/** Which data a layer shows, however it was made. `undefined` for a file and for a text of several things. */
export function dataKeyOf(layer: CastLayer): DataKey | undefined {
  switch (layer.type) {
    case "text":
      return keyOf<keyof typeof DATA_TEXTS, string>(DATA_TEXTS, layer.text.trim());
    case "picture":
      return keyOf<keyof typeof DATA_SOURCES, CastPictureLayer["source"]>(DATA_SOURCES, layer.source);
    case "bans":
      return `bans_${layer.side}`;
    case "roster":
      return `roster_${layer.side}`;
    case "media":
      return undefined;
    default:
      return layer.type;
  }
}

export interface LayerWords {
  data: (key: DataKey) => string;
  placeholder: (name: CastPlaceholder) => string;
  /** A text layer nothing is written in yet. */
  emptyText: string;
  /** An uploaded file that is not in the library any more. */
  file: string;
}

/** The layer's own name, or what it is: «Left team name», «Frame.png», the words of a caption. */
export function layerTitle(
  layer: CastLayer,
  assets: readonly CastAsset[],
  words: LayerWords
): string {
  if (layer.name) return layer.name;
  if (layer.type === "media") {
    return assets.find((asset) => asset.id === layer.asset_id)?.name ?? words.file;
  }
  const key = dataKeyOf(layer);
  if (key) return words.data(key);
  const text = (layer as CastTextLayer).text.replace(TOKEN, (_, name: CastPlaceholder) =>
    words.placeholder(name)
  );
  return text.trim() || words.emptyText;
}

/** Layers with something of the tournament in them: frames, files and plain captions are nothing without the scene. */
function showsData(layer: CastLayer): boolean {
  if (layer.type === "shape" || layer.type === "media") return false;
  if (layer.type !== "text") return true;
  return [...layer.text.matchAll(TOKEN)].some(([, name]) => (CAST_PLACEHOLDERS as readonly string[]).includes(name));
}

/** The layers worth an address of their own, by scene, the topmost first, as the editor lists them. */
export function dataLayersByScene(document: CastStyleDocument): { scene: CastSceneKey; layers: CastLayer[] }[] {
  return CAST_SCENE_KEYS.map((scene) => ({
    scene,
    layers: document.scenes[scene].layers.filter(showsData).reverse()
  })).filter(({ layers }) => layers.length > 0);
}
