// @vitest-environment happy-dom
import { act, useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { castPalette } from "@/lib/cast/palette";
import { createLayer } from "@/lib/cast/layer-factory";
import type { CastLayer } from "@/types/cast.types";
import { mount, press, unmount } from "./__fixtures__/dom";

vi.mock("@/services/cast.service", () => ({
  default: { listAssets: vi.fn(), uploadAsset: vi.fn() }
}));

import { LayerProperties } from "./LayerProperties";

const palette = castPalette({ a: null, b: null, event: null }, { a: null, b: null, event: null });
let layer: CastLayer;

function Editor() {
  const [current, setCurrent] = useState(layer);
  return (
    <LayerProperties
      workspaceId={3}
      layer={current}
      title="Layer"
      assets={[]}
      palette={palette}
      onChange={(patch) => {
        const values = typeof patch === "function" ? patch(layer) : patch;
        layer = { ...layer, ...values } as CastLayer;
        setCurrent(layer);
      }}
      onLater={() => vi.fn()}
      onDuplicate={vi.fn()}
      onDelete={vi.fn()}
    />
  );
}
const open = (next: CastLayer) => {
  layer = next;
  return mount(<Editor />);
};
const field = (name: string) => {
  const label = [...document.querySelectorAll("label")].find((node) => node.textContent === name);
  return document.getElementById(label!.htmlFor) as HTMLInputElement;
};
const colour = (name: string) =>
  document.querySelector<HTMLElement>(`button[aria-label^="${name}: "]`);
const type = (name: string, value: string) =>
  act(async () => {
    const input = field(name);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

afterEach(unmount);

describe.each(["banner", "mvp"] as const)("the plate of a %s", (kind) => {
  it("offers a colour of the text only on a fill of its own, and says why", async () => {
    const start = createLayer(kind, { id: kind });
    await open(start);
    expect(colour("Colour")).toBeNull();
    expect(document.body.textContent).toContain("The text turns dark or white by itself");

    await press(field("Plate colour"));
    await press("Own colour");
    expect(layer).toMatchObject({ fill: "event-plate" });
    expect(document.body.textContent).not.toContain("The text turns dark or white by itself");
    await press(colour("Colour")!);
    await press("Winner or drafting team, light");
    expect(layer).toMatchObject({ style: { color: "focus-body" } });

    await press(field("Plate colour"));
    await press("Team colour");
    expect(layer).toMatchObject({ fill: null });
  });
});

it("offers for a roster only what its look draws", async () => {
  const labels = () => [...document.querySelectorAll("label")].map((label) => label.textContent);
  await open(createLayer("roster", { id: "roster" }));
  expect(labels()).toContain("Ranks");
  expect(labels()).not.toContain("Greyscale");
  await press(field("Look"));
  await press("Portraits");
  expect(layer).toMatchObject({ look: "tiles" });
  expect(labels()).toContain("Greyscale");
  expect(labels()).not.toContain("Ranks");
});

it("takes the plate under a caster's name off and puts it back", async () => {
  await open(createLayer("casters", { id: "casters" }));
  await press(field("Plate under the name"));
  expect(layer).toMatchObject({ row: null });
  await press(field("Plate under the name"));
  expect(layer).toMatchObject({ row: expect.stringMatching(/./) });
});

it("keeps the picks within the rows the server takes", async () => {
  await open(createLayer("picks", { id: "picks" }));
  await type("Rows", "20");
  expect(layer).toMatchObject({ rows: 12 });
  await type("Rows", "0");
  expect(layer).toMatchObject({ rows: 1 });
  await type("Gap", "14");
  await press(colour("Row colour")!);
  await press("Event, dark");
  expect(layer).toMatchObject({ gap: 14, row: "event-dark" });
});
