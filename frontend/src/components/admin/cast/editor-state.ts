import { MAX_EXTENT } from "@/components/admin/cast/geometry";
import { CAST_SCENE_KEYS } from "@/lib/cast/scenes";
import type {
  CastColors,
  CastLayer,
  CastScene,
  CastSceneKey,
  CastStyleDocument,
  CastTransition
} from "@/types/cast.types";

/** `CastScene.layers` of the contract. */
export const MAX_LAYERS = 80;
const HISTORY = 100;
/** How far a copy lies from its original, so it does not hide it. */
const COPY_OFFSET = 20;

export interface EditorState {
  document: CastStyleDocument;
  /** The document the server has. Undoing back to this very object leaves nothing to save. */
  saved: CastStyleDocument;
  scene: CastSceneKey;
  selectedId: string | null;
  past: CastStyleDocument[];
  future: CastStyleDocument[];
  /** The step in progress: edits of one group (a drag, a typed name) are undone together. */
  group: string | null;
}

export type SceneEdit = (scene: CastScene) => CastScene;

export type EditorAction =
  | { type: "scene"; scene: CastSceneKey }
  | { type: "select"; id: string | null }
  /**
   * Puts a new layer on top and selects it.
   * `scene` is where the work began: a file may arrive after another scene was opened.
   */
  | { type: "add"; scene?: CastSceneKey; layer: CastLayer }
  /** Edits the open scene, or the named one. `select` moves the selection along, if that scene is open. */
  | {
      type: "edit";
      scene?: CastSceneKey;
      edit: SceneEdit;
      select?: string | null;
      group?: string;
    }
  | { type: "colors"; colors: Partial<CastColors>; group?: string }
  | { type: "motion"; motion: boolean }
  | { type: "transition"; transition: Partial<CastTransition> }
  /** Ends the step in progress: the mouse went up, the field lost focus. */
  | { type: "seal" }
  | { type: "undo" }
  | { type: "redo" }
  /** The server took this document; edits made meanwhile stay unsaved. */
  | { type: "saved"; document: CastStyleDocument };

export function initEditor(document: CastStyleDocument): EditorState {
  return {
    document,
    saved: document,
    scene: "match",
    selectedId: null,
    past: [],
    future: [],
    group: null
  };
}

function commit(
  state: EditorState,
  document: CastStyleDocument,
  group: string | null
): EditorState {
  const continues = group !== null && group === state.group;
  return {
    ...state,
    document,
    past: continues ? state.past : [...state.past.slice(1 - HISTORY), state.document],
    future: [],
    group
  };
}

/** An undone edit is shown: the scene it was made on opens. */
function restore(state: EditorState, document: CastStyleDocument): EditorState {
  const changed = (key: CastSceneKey) => document.scenes[key] !== state.document.scenes[key];
  const scene = changed(state.scene) ? state.scene : (CAST_SCENE_KEYS.find(changed) ?? state.scene);
  return {
    ...state,
    document,
    scene,
    selectedId: scene === state.scene ? state.selectedId : null,
    group: null
  };
}

export function editorReducer(state: EditorState, action: EditorAction): EditorState {
  switch (action.type) {
    case "scene":
      return { ...state, scene: action.scene, selectedId: null, group: null };
    case "select":
      return { ...state, selectedId: action.id, group: null };
    case "edit": {
      const key = action.scene ?? state.scene;
      const before = state.document.scenes[key];
      const after = action.edit(before);
      if (after === before) return state;
      const next = commit(
        state,
        { ...state.document, scenes: { ...state.document.scenes, [key]: after } },
        action.group ?? null
      );
      return action.select === undefined || key !== state.scene
        ? next
        : { ...next, selectedId: action.select };
    }
    case "add": {
      const target = state.document.scenes[action.scene ?? state.scene];
      if (target.layers.length >= MAX_LAYERS) return state;
      const { layer } = action;
      return editorReducer(state, {
        type: "edit",
        scene: action.scene,
        edit: (scene) => ({ ...scene, layers: [...scene.layers, layer] }),
        select: layer.id
      });
    }
    case "colors":
      return commit(
        state,
        { ...state.document, colors: { ...state.document.colors, ...action.colors } },
        action.group ?? null
      );
    case "motion":
      return commit(state, { ...state.document, motion: action.motion }, null);
    case "transition":
      return commit(
        state,
        { ...state.document, transition: { ...state.document.transition, ...action.transition } },
        "transition"
      );
    case "seal":
      return state.group === null ? state : { ...state, group: null };
    case "undo": {
      const document = state.past.at(-1);
      if (!document) return state;
      return {
        ...restore(state, document),
        past: state.past.slice(0, -1),
        future: [state.document, ...state.future]
      };
    }
    case "redo": {
      const [document, ...future] = state.future;
      if (!document) return state;
      return { ...restore(state, document), past: [...state.past, state.document], future };
    }
    case "saved":
      return { ...state, saved: action.document };
  }
}

export const removeLayer =
  (id: string): SceneEdit =>
  (scene) => ({ ...scene, layers: scene.layers.filter((layer) => layer.id !== id) });

/** The copy lies right above its original. */
export const duplicateLayer =
  (id: string, copyId: string): SceneEdit =>
  (scene) => {
    const index = scene.layers.findIndex((layer) => layer.id === id);
    if (index < 0) return scene;
    const source = scene.layers[index];
    const copy = {
      ...source,
      id: copyId,
      x: Math.min(MAX_EXTENT, source.x + COPY_OFFSET),
      y: Math.min(MAX_EXTENT, source.y + COPY_OFFSET)
    };
    return { ...scene, layers: scene.layers.toSpliced(index + 1, 0, copy) };
  };

/** `ids` as the list shows them, the top layer first. */
export const reorderLayers =
  (ids: readonly string[]): SceneEdit =>
  (scene) => {
    const byId = new Map(scene.layers.map((layer) => [layer.id, layer]));
    return { ...scene, layers: ids.toReversed().flatMap((id) => byId.get(id) ?? []) };
  };

/** `change` gets the layer as it is now and returns it, or a changed copy. */
export const changeLayer =
  (id: string, change: (layer: CastLayer) => CastLayer): SceneEdit =>
  (scene) => {
    const index = scene.layers.findIndex((layer) => layer.id === id);
    if (index < 0) return scene;
    const after = change(scene.layers[index]);
    return after === scene.layers[index]
      ? scene
      : { ...scene, layers: scene.layers.with(index, after) };
  };
