import { describe, expect, it } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import { dataLayersByScene, layerTitle, type LayerWords } from "@/lib/cast/layer-title";
import { CAST_PLACEHOLDERS } from "@/lib/cast/placeholders";
import { createLayer } from "@/lib/cast/layer-factory";
import { BLANK_DOCUMENT } from "@/lib/cast/template";
import type { CastAsset } from "@/types/cast.types";

const file = { id: 4, kind: "image", name: "Frame.png" } as CastAsset;
const text = (value: string, id = "text") => createLayer("text", { id, text: value });
const media = createLayer("media", { id: "frame", asset_id: 4 });

describe("layer titles", () => {
  const words: LayerWords = {
    data: (key) => `data:${key}`,
    placeholder: (name) => `<${name}>`,
    emptyText: "Text",
    file: "File"
  };

  it("prefers the organizer's own name", () => {
    expect(layerTitle(createLayer("picture", { id: "cover", source: "cover", name: "Back" }), [], words)).toBe("Back");
  });

  it("calls a file by its name and a caption by its words", () => {
    expect(layerTitle(media, [file], words)).toBe("Frame.png");
    expect(layerTitle(media, [], words)).toBe("File");
    expect(layerTitle(text("{team_a}"), [], words)).toBe("data:name_a");
    expect(layerTitle(text("Map {map}!"), [], words)).toBe("Map <map>!");
    expect(layerTitle(text("  "), [], words)).toBe("Text");
  });
});

describe.each([
  ["ru", ru],
  ["en", en]
])("names in the %s layer list", (_, messages) => {
  it("fit its column: 21 letters at most", () => {
    const { data, parts } = messages.cast.layers;
    expect(Object.keys(parts)).toEqual([...CAST_PLACEHOLDERS]);
    expect([...Object.values(data), ...Object.values(parts)].filter((name) => name.length > 21)).toEqual([]);
  });
});

it("gives an address to what shows the tournament, not to frames, files and plain captions", () => {
  const layers = [
    createLayer("shape", { id: "plate" }),
    media,
    text("Live", "caption"),
    text("{gg}", "braces"),
    text("Map {map}", "map"),
    createLayer("bracket", { id: "bracket", hidden: true })
  ];
  const document = {
    ...BLANK_DOCUMENT,
    scenes: { ...BLANK_DOCUMENT.scenes, bracket: { background: null, layers } }
  };
  expect(
    dataLayersByScene(document).map((group) => [group.scene, group.layers.map((layer) => layer.id)])
  ).toEqual([["bracket", ["bracket", "map"]]]);
});
