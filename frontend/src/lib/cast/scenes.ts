import type { CastSceneKey } from "@/types/cast.types";

/** Every scene is drawn on this canvas; whoever shows it smaller scales the whole of it. */
export const CAST_WIDTH = 1920;
export const CAST_HEIGHT = 1080;

/** In the order the panel, the editor and the OBS collection list them. */
export const CAST_SCENE_KEYS = [
  "match",
  "rosters",
  "bans",
  "result",
  "bracket",
  "draft",
  "casters",
  "teams",
  "soon",
  "pause"
] as const satisfies readonly CastSceneKey[];

export function isCastSceneKey(value: string): value is CastSceneKey {
  return (CAST_SCENE_KEYS as readonly string[]).includes(value);
}

/**
 * Scene names in the OBS collection we hand out, by the language it was made in.
 * A scene page switches scenes by name, so these are a contract with every
 * collection already imported: adding a language is fine, renaming is not.
 */
export const OBS_SCENE_NAMES: Record<"ru" | "en", Record<CastSceneKey, string>> = {
  ru: {
    match: "Kacheli Матч",
    rosters: "Kacheli Составы",
    bans: "Kacheli Карты и баны",
    result: "Kacheli Итоги",
    bracket: "Kacheli Сетка",
    draft: "Kacheli Драфт",
    casters: "Kacheli Кастеры",
    teams: "Kacheli Команды",
    soon: "Kacheli Скоро начнём",
    pause: "Kacheli Пауза"
  },
  en: {
    match: "Kacheli Match",
    rosters: "Kacheli Rosters",
    bans: "Kacheli Maps and bans",
    result: "Kacheli Results",
    bracket: "Kacheli Bracket",
    draft: "Kacheli Draft",
    casters: "Kacheli Casters",
    teams: "Kacheli Teams",
    soon: "Kacheli Starting soon",
    pause: "Kacheli Break"
  }
};

/** Our transition in that collection. The scene pages know it by its name too, so it is as fixed as theirs. */
export const OBS_TRANSITION_NAMES = { ru: "Kacheli Переход", en: "Kacheli Transition" } as const;

/** Which of our scenes an OBS scene name is; `null` for the caster's own. */
export function castSceneOfObsName(name: string): CastSceneKey | null {
  for (const names of Object.values(OBS_SCENE_NAMES)) {
    const key = CAST_SCENE_KEYS.find((candidate) => names[candidate] === name);
    if (key) return key;
  }
  return null;
}

/** The caster's panel: a tab, a phone, or a dock inside OBS. */
export const castPanelPath = (slug: string) => `/cast/${slug}`;

/**
 * The address an OBS browser source shows one scene from. By id, because it has
 * to outlive a renamed community and to open for nobody in particular: a slug
 * resolves only for members while the community is not listed.
 */
export const castScenePath = (workspaceId: number, scene: CastSceneKey) => `/cast/${workspaceId}/${scene}`;

/** The one layer with every scene in it, for a streamer's own scene in OBS. */
export const castLivePath = (workspaceId: number) => `/cast/${workspaceId}/live`;

/** The player's own match for their stream, whoever casts it. */
export const playerStripPath = (playerId: number) => `/cast/player/${playerId}`;

/**
 * One layer of a scene by itself, see-through and as large as its window: for
 * scenes people build in OBS themselves, and for other sites. It follows the
 * broadcast; `tournamentId` pins it to one tournament instead.
 */
export const castLayerPath = (workspaceId: number, scene: CastSceneKey, layer: string, tournamentId?: number) =>
  `${castScenePath(workspaceId, scene)}?layer=${layer}${tournamentId === undefined ? "" : `&tournament=${tournamentId}`}`;
