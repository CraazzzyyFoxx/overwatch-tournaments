import {
  CAST_HEIGHT,
  CAST_SCENE_KEYS,
  CAST_WIDTH,
  castScenePath,
  OBS_SCENE_NAMES,
  OBS_TRANSITION_NAMES
} from "@/lib/cast/scenes";

/** `webpage_control_level` of obs-browser: the page may read the scenes and switch them. */
const ADVANCED_ACCESS = 4;

const GAME_CAPTURE_NAME = { ru: "Захват игры", en: "Game capture" };

/** OBS finds a scene's items by name, and scenes are sources too: our layer cannot be called what its scene is. */
const layerName = {
  ru: (scene: string) => `${scene} (графика)`,
  en: (scene: string) => `${scene} (graphics)`
};

/**
 * One full-canvas layer. The `_rel` values are what current OBS reads, so the
 * layer fills a canvas of any 16:9 size; older versions read the pixels.
 */
const fullCanvasItem = (name: string, id: number) => ({
  name,
  id,
  visible: true,
  locked: true,
  align: 5,
  rot: 0,
  pos: { x: 0, y: 0 },
  scale: { x: 1, y: 1 },
  bounds_type: 2,
  bounds_align: 0,
  bounds: { x: CAST_WIDTH, y: CAST_HEIGHT },
  scale_ref: { x: CAST_WIDTH, y: CAST_HEIGHT },
  pos_rel: { x: -16 / 9, y: -1 },
  scale_rel: { x: 1, y: 1 },
  bounds_rel: { x: 32 / 9, y: 2 }
});

/**
 * The scene collection OBS imports beside the caster's own ones: our scenes,
 * each one browser source, and the transition between them.
 */
export function buildSceneCollection({
  origin,
  workspaceId,
  communityName,
  locale,
  transition
}: {
  origin: string;
  workspaceId: number;
  communityName: string;
  locale: "ru" | "en";
  /** The video the caster saves next to this file, and when OBS changes the scene under it. */
  transition: { fileName: string; changeMs: number };
}) {
  const sceneNames = OBS_SCENE_NAMES[locale];
  const gameCapture = {
    id: "game_capture",
    versioned_id: "game_capture",
    name: GAME_CAPTURE_NAME[locale],
    settings: { capture_mode: "any_fullscreen" }
  };

  const layers = CAST_SCENE_KEYS.map((key) => ({
    id: "browser_source",
    versioned_id: "browser_source",
    name: layerName[locale](sceneNames[key]),
    settings: {
      url: `${origin}${castScenePath(workspaceId, key)}`,
      width: CAST_WIDTH,
      height: CAST_HEIGHT,
      css: "",
      shutdown: false,
      restart_when_active: false,
      reroute_audio: false,
      webpage_control_level: ADVANCED_ACCESS
    }
  }));

  const scenes = CAST_SCENE_KEYS.map((key, index) => {
    // Bottom to top: the game lies under our graphics.
    const names = key === "match" ? [gameCapture.name, layers[index].name] : [layers[index].name];
    return {
      id: "scene",
      versioned_id: "scene",
      name: sceneNames[key],
      settings: {
        custom_size: false,
        id_counter: names.length,
        items: names.map((name, item) => fullCanvasItem(name, item + 1))
      }
    };
  });

  return {
    name: `Kacheli ${communityName}`,
    version: 2,
    current_scene: sceneNames.match,
    current_program_scene: sceneNames.match,
    scene_order: scenes.map(({ name }) => ({ name })),
    sources: [gameCapture, ...layers, ...scenes],
    current_transition: OBS_TRANSITION_NAMES[locale],
    transitions: [
      {
        id: "obs_stinger_transition",
        name: OBS_TRANSITION_NAMES[locale],
        settings: {
          // A path that starts with "./" is looked for beside the imported file. OBS on a Mac asks where it is instead.
          path: `./${transition.fileName}`,
          // Milliseconds, not frames.
          tp_type: 0,
          transition_point: transition.changeMs
        }
      }
    ]
  };
}
