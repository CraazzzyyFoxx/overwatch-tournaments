// @vitest-environment happy-dom
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { castPalette } from "@/lib/cast/palette";
import { createLayer } from "@/lib/cast/layer-factory";
import type { CastAsset, CastBracketLayer } from "@/types/cast.types";
import { control, mount, press, unmount } from "./__fixtures__/dom";

vi.mock("@/services/cast.service", () => ({
  default: { listAssets: vi.fn(), uploadAsset: vi.fn() }
}));

import { LayerProperties, type LayerPatch } from "./LayerProperties";

const palette = castPalette({ a: null, b: null, event: null }, { a: null, b: null, event: null });
const file = (id: number, kind: CastAsset["kind"], name: string) =>
  ({ id, kind, name, url: `https://files.test/${id}` }) as CastAsset;
const assets = [file(1, "image", "Card.png"), file(2, "video", "Loop.webm")];
const start = createLayer("bracket", { id: "bracket" });
let layer: CastBracketLayer;
const change = (patch: LayerPatch) => {
  const values = typeof patch === "function" ? patch(layer) : patch;
  layer = { ...layer, ...(values as Partial<CastBracketLayer>) };
};

function Editor() {
  const [current, setCurrent] = useState(start);
  return (
    <LayerProperties
      workspaceId={3}
      layer={current}
      title="Bracket"
      assets={assets}
      palette={palette}
      onChange={(patch) => {
        change(patch);
        setCurrent(layer);
      }}
      onLater={() => vi.fn()}
      onDuplicate={vi.fn()}
      onDelete={vi.fn()}
    />
  );
}

/** The switch a visible label belongs to. */
const toggle = (name: string) => {
  const label = [...document.querySelectorAll("label")].find((node) => node.textContent === name)!;
  return press(document.getElementById(label.htmlFor)!);
};

const swatches = (name: string) =>
  [...document.querySelectorAll("button")].filter((node) =>
    node.getAttribute("aria-label")?.startsWith(`${name}, colour`)
  ).length;

beforeEach(async () => {
  layer = start;
  await mount(<Editor />);
});
afterEach(unmount);

describe("the settings of a bracket", () => {
  it("hides a part together with its colour, and brings it back in the platform's", async () => {
    for (const [name, field] of [
      ["Number strip", "strip"],
      ["Names of rounds", "rounds"]
    ] as const) {
      await toggle(name);
      expect(layer[field]).toBeNull();
      expect(swatches(name)).toBe(0);
      await toggle(name);
      expect(layer[field]).toBe(start[field]);
      expect(swatches(name)).toBe(1);
    }
  });

  it("switches the Bo3 line and the way of the teams", async () => {
    await toggle("Bo3 line");
    await toggle("Way of the teams on air");
    expect(layer).toMatchObject({ footer: false, paths: false });
  });

  it("puts a picture under one kind of card and takes it away again", async () => {
    await press("Picture on air: choose a picture");
    // A loop would run once for every card.
    expect(document.querySelector("[role=dialog]")?.textContent).not.toContain("Loop.webm");
    await press("Card.png");
    expect(layer).toMatchObject({ card_asset_id: null, live_asset_id: 1 });

    await press("Picture on air: remove the picture");
    expect(layer.live_asset_id).toBeNull();
    expect(control("Picture on air: choose a picture")).toBeTruthy();
  });

  it("offers the colour of a text only while the text is there", async () => {
    const offered = (label: string) =>
      [...document.querySelectorAll("button")].some((node) =>
        node.getAttribute("aria-label")?.startsWith(`${label}: `)
      );
    expect(offered("Text on it")).toBe(false);
    await press("Picture on air: choose a picture");
    await press("Card.png");
    expect(offered("Text on it")).toBe(true);
    expect(offered("Text of the names")).toBe(true);
    await toggle("Names of rounds");
    expect(offered("Text of the names")).toBe(false);
  });

  it("changes the colour of one part only", async () => {
    await press(document.querySelector<HTMLElement>('[aria-label^="Winner’s score"]')!);
    await press("Left side, rich");
    expect(layer).toEqual({ ...start, winner: "a-fill" });
  });
});
