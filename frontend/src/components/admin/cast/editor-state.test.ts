import { describe, expect, it } from "vitest";

import type { CastLayer, CastScene, CastStyleDocument } from "@/types/cast.types";
import {
  changeLayer,
  duplicateLayer,
  editorReducer,
  initEditor,
  removeLayer,
  reorderLayers,
  type EditorAction
} from "./editor-state";
import { newLayerId } from "./layer-ids";

const layer = (id: string) => ({ id, type: "shape", x: 0, y: 0, w: 100, h: 100 }) as CastLayer;
const scene = (...ids: string[]): CastScene => ({ background: null, layers: ids.map(layer) });
const documentOf = (): CastStyleDocument => ({
  version: 1,
  colors: { a: null, b: null, event: null },
  motion: true,
  scenes: {
    match: scene("back", "middle", "front"),
    rosters: scene(),
    bans: scene(),
    result: scene(),
    bracket: scene(),
    draft: scene(),
    pause: scene("timer")
  }
});

const run = (...actions: EditorAction[]) => actions.reduce(editorReducer, initEditor(documentOf()));
const moveTo = (id: string, x: number, group?: string): EditorAction => ({
  type: "edit",
  edit: changeLayer(id, (before) => ({ ...before, x })),
  group
});
const xOf = (state: ReturnType<typeof run>, id: string) =>
  state.document.scenes.match.layers.find((candidate) => candidate.id === id)?.x;

describe("history", () => {
  it("undoes a whole drag at once, and redoes it", () => {
    const dragged = run(
      moveTo("back", 5),
      moveTo("front", 10, "drag:1"),
      moveTo("front", 20, "drag:1"),
      moveTo("front", 30, "drag:1"),
      { type: "seal" }
    );
    const undone = editorReducer(dragged, { type: "undo" });
    expect(xOf(undone, "front")).toBe(0);
    expect(xOf(undone, "back")).toBe(5);
    expect(xOf(editorReducer(undone, { type: "redo" }), "front")).toBe(30);
  });

  it("keeps two edits of one field apart once the field was left", () => {
    const state = run(moveTo("front", 1, "x"), { type: "seal" }, moveTo("front", 2, "x"), {
      type: "undo"
    });
    expect(xOf(state, "front")).toBe(1);
  });

  it("has nothing to save after everything is undone", () => {
    const state = run(moveTo("front", 1));
    expect(state.document).not.toBe(state.saved);
    const undone = editorReducer(state, { type: "undo" });
    expect(undone.document).toBe(undone.saved);
  });

  it("keeps edits made while the save was on its way unsaved", () => {
    const sent = run(moveTo("front", 1));
    const later = editorReducer(editorReducer(sent, moveTo("front", 2)), {
      type: "saved",
      document: sent.document
    });
    expect(later.document).not.toBe(later.saved);
    expect(xOf(editorReducer(later, { type: "undo" }), "front")).toBe(1);
  });

  it("opens the scene whose edit it undoes", () => {
    const state = run(moveTo("front", 1), { type: "scene", scene: "pause" }, { type: "undo" });
    expect(state.scene).toBe("match");
  });

  it("takes the motion switch back and brings it again", () => {
    const state = run({ type: "motion", motion: false });
    const undone = editorReducer(state, { type: "undo" });
    expect(undone.document).toBe(undone.saved);
    expect(undone.document.motion).toBe(true);
    expect(editorReducer(undone, { type: "redo" }).document.motion).toBe(false);
  });

  it("does not make a step of an edit that changed nothing", () => {
    expect(run({ type: "edit", edit: changeLayer("front", (before) => before) }).past).toEqual([]);
  });
});

describe("layers", () => {
  it("puts each copy right above its original, under an id the server takes", () => {
    const first = newLayerId("community-logo");
    const second = newLayerId("community-logo");
    const copied = duplicateLayer("back", first)(documentOf().scenes.match);
    const ids = duplicateLayer("back", second)(copied).layers.map(({ id }) => id);
    expect(ids).toEqual(["back", second, first, "middle", "front"]);
    expect(first).not.toBe(second);
    expect(first).toMatch(/^[a-z0-9-]{1,40}$/);
  });

  it("reorders by the list, whose first row is the top layer", () => {
    const { layers } = reorderLayers(["back", "front", "middle"])(documentOf().scenes.match);
    expect(layers.map(({ id }) => id)).toEqual(["middle", "front", "back"]);
  });

  it("adds on top and selects the new layer", () => {
    const state = run({ type: "add", layer: layer("new") });
    const ids = state.document.scenes.match.layers.map(({ id }) => id);
    expect(ids).toEqual(["back", "middle", "front", "new"]);
    expect(state.selectedId).toBe("new");
  });

  it("adds to the scene the work began on, without moving the selection of the open one", () => {
    const state = run(
      { type: "scene", scene: "pause" },
      { type: "select", id: "timer" },
      { type: "add", scene: "match", layer: layer("late") }
    );
    expect(state.document.scenes.match.layers.at(-1)?.id).toBe("late");
    expect(state.document.scenes.pause.layers).toHaveLength(1);
    expect(state.selectedId).toBe("timer");
  });

  it("removes only the named one", () => {
    expect(removeLayer("middle")(documentOf().scenes.match).layers.map(({ id }) => id)).toEqual([
      "back",
      "front"
    ]);
  });
});
