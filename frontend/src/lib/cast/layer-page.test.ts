import { describe, expect, it } from "vitest";

import { findCastLayer, parseCastPageQuery, placeCastLayer } from "@/lib/cast/layer-page";
import { createLayer } from "@/lib/cast/layer-factory";
import { BLANK_DOCUMENT, TEMPLATE_DOCUMENT } from "@/lib/cast/template";
import type { CastLayer, CastSceneKey } from "@/types/cast.types";

describe("parseCastPageQuery", () => {
  it("reads what our own addresses carry and refuses everything else", () => {
    expect(parseCastPageQuery({})).toEqual({ layer: null, tournamentId: null });
    // OBS and other sites may add parameters of their own.
    expect(parseCastPageQuery({ layer: "roster-a", tournament: "72", utm: "x" })).toEqual({
      layer: "roster-a",
      tournamentId: 72
    });
    for (const query of [
      { layer: "" },
      { layer: "Roster A" },
      { layer: ["a", "b"] },
      { tournament: "" },
      { tournament: "0" },
      { tournament: "7e3" },
      { tournament: ["1", "2"] }
    ]) {
      expect(parseCastPageQuery(query), JSON.stringify(query)).toBeNull();
    }
  });
});

describe("findCastLayer", () => {
  const styled = (scene: CastSceneKey, ...layers: CastLayer[]) => ({
    ...BLANK_DOCUMENT,
    scenes: { ...BLANK_DOCUMENT.scenes, [scene]: { background: null, layers } }
  });

  it("finds a layer by its id, also one the scene hides", () => {
    const own = createLayer("text", { id: "bracket", text: "own", hidden: true });
    const document = styled("bracket", createLayer("bracket", { id: "x1" }), own);
    expect(findCastLayer(document, "bracket", "bracket")).toEqual({ ...own, hidden: false });
  });

  it("finds the first of a kind by the name of the kind", () => {
    const document = styled("bracket", createLayer("shape", { id: "x0" }), createLayer("bracket", { id: "x1" }));
    expect(findCastLayer(document, "bracket", "bracket")?.id).toBe("x1");
  });

  it("lets the layer that shows the same thing stand in for a template id the style does not have", () => {
    const document = styled(
      "rosters",
      createLayer("text", { id: "x0", text: "{team_a}" }),
      createLayer("roster", { id: "x1", side: "a" }),
      createLayer("roster", { id: "x2", side: "b" })
    );
    expect(findCastLayer(document, "rosters", "roster-b")?.id).toBe("x2");
    expect(findCastLayer(document, "rosters", "name-a")?.id).toBe("x0");
    // Not the other team, and not some other text.
    expect(findCastLayer(document, "rosters", "name-b")).toMatchObject({ id: "name-b", text: "{team_b}" });
  });

  it("falls back to the template's own layer, and to nothing for an id nobody has", () => {
    expect(findCastLayer(BLANK_DOCUMENT, "bracket", "bracket")?.type).toBe("bracket");
    expect(findCastLayer(TEMPLATE_DOCUMENT, "bracket", "gone")).toBeNull();
  });
});

describe("placeCastLayer", () => {
  const bracket = createLayer("bracket", { id: "bracket", x: 80, y: 200, w: 1780, h: 800 });

  it("lays a bracket out for the window, and for no less than the floor where there is one", () => {
    const placed = placeCastLayer(bracket, { w: 2560, h: 700 }, null);
    expect(placed).toMatchObject({ scale: 1, canvas: { w: 2560, h: 700 }, layer: { x: 0, y: 0, w: 2560, h: 700 } });
    expect(placeCastLayer(bracket, { w: 900, h: 700 }, { w: 1200, h: 500 }).layer).toMatchObject({ w: 1200, h: 700 });
  });

  it("scales any other layer to fit from the top left corner, with the whole window for its canvas", () => {
    const layer = createLayer("roster", { id: "roster-a", x: 80, y: 640, w: 800, h: 400 });
    const { scale, canvas, layer: moved } = placeCastLayer(layer, { w: 400, h: 400 }, null);
    expect(scale).toBe(0.5);
    expect(canvas).toEqual({ w: 800, h: 800 });
    expect(moved).toMatchObject({ x: 0, y: 0, w: 800, h: 400 });
  });
});
