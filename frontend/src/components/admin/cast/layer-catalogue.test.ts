import { describe, expect, it } from "vitest";

import { dataKeyOf } from "@/lib/cast/layer-title";
import type { CastAsset, CastLayer } from "@/types/cast.types";
import { DATA_GROUPS, createDataLayer, createMediaLayer } from "./layer-catalogue";

const keys = DATA_GROUPS.flatMap((group) => [...group.items]);
const overlap = (one: CastLayer, two: CastLayer) =>
  one.x < two.x + two.w && two.x < one.x + one.w && one.y < two.y + two.h && two.y < one.y + one.h;
const file = { id: 4, kind: "image", name: "Frame.png" } as CastAsset;

describe("the data menu", () => {
  it.each(keys)("makes a layer for %s that is then called by the same name", (key) => {
    const layer = createDataLayer(key, "match");
    expect(dataKeyOf(layer)).toBe(key);
    expect(layer.x).toBeGreaterThanOrEqual(0);
    expect(layer.x + layer.w).toBeLessThanOrEqual(1920);
    expect(layer.y + layer.h).toBeLessThanOrEqual(1080);
    expect(layer.id).toMatch(/^[a-z0-9-]{1,40}$/);
  });

  it("gives the second layer of a kind its own id", () => {
    const first = createDataLayer("name_a", "match");
    expect(createDataLayer("name_a", "match").id).not.toBe(first.id);
  });

  it.each(["result", "draft"] as const)(
    "puts the parts of the scene %s beside each other",
    (scene) => {
      const parts = DATA_GROUPS.find(({ key }) => key === scene)!
        // The map's picture is the backdrop of the words on it.
        .items.filter((key) => key !== "result_map")
        .map((key) => createDataLayer(key, scene));
      for (const [index, one] of parts.entries()) {
        for (const two of parts.slice(index + 1)) {
          expect(overlap(one, two), `${one.id} over ${two.id}`).toBe(false);
        }
      }
    }
  );
});

describe("an uploaded picture", () => {
  it("keeps its proportions and shrinks only when it does not fit", () => {
    const room = { w: 1920, h: 1080 };
    expect(createMediaLayer(file, { w: 400, h: 100 }, room)).toMatchObject({
      w: 400,
      h: 100,
      x: 760,
      y: 490
    });
    expect(createMediaLayer(file, { w: 3840, h: 1080 }, room)).toMatchObject({
      w: 1920,
      h: 540
    });
  });
});
