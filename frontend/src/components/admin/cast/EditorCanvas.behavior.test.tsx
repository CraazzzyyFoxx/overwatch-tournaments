// @vitest-environment happy-dom
import { act } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { createLayer } from "@/lib/cast/layer-factory";
import { TEMPLATE_DOCUMENT } from "@/lib/cast/template";
import type { CastData } from "@/hooks/cast/useCastData";
import { mount, unmount } from "./__fixtures__/dom";

vi.mock("@/components/cast/CastSceneView", () => ({ CastSceneView: () => null }));

import { EditorCanvas } from "./EditorCanvas";

const onPlace = vi.fn();
const onDragEnd = vi.fn();
const onSelect = vi.fn();
const plate = createLayer("shape", { id: "plate", x: 100, y: 100, w: 200, h: 200 });
const banner = createLayer("banner", { id: "banner", x: 300, y: 100, w: 400, h: 200 });
const under = createLayer("shape", { id: "under", x: 300, y: 100, w: 400, h: 200 });

beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly report: (entries: object[]) => void) {}
      // Room for the canvas at its full size: a screen pixel is a canvas pixel.
      observe() {
        this.report([{ contentRect: { width: 1920, height: 2000 } }]);
      }
      disconnect() {}
    }
  );
  await mount(
    <EditorCanvas
      document={{
        ...TEMPLATE_DOCUMENT,
        scenes: {
          ...TEMPLATE_DOCUMENT.scenes,
          match: { background: null, layers: [plate, under, banner] }
        }
      }}
      scene="match"
      assets={[]}
      data={{} as CastData}
      mapUrl={null}
      showHud={false}
      selectedId="plate"
      onSelect={onSelect}
      onPlace={onPlace}
      onDragEnd={onDragEnd}
    />
  );
});
afterEach(async () => {
  await unmount();
  vi.unstubAllGlobals();
});

async function pointer(type: string, pointerId: number, clientX: number) {
  const stage = document.querySelector<HTMLElement>("[role=application]")!;
  stage.setPointerCapture = () => {};
  await act(
    async () =>
      void stage.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          button: 0,
          altKey: true,
          pointerId,
          clientX,
          clientY: 150
        })
      )
  );
}

it("follows the pointer that took the layer and no other", async () => {
  await pointer("pointerdown", 1, 150);
  await pointer("pointerdown", 2, 250);
  await pointer("pointermove", 2, 900);
  await pointer("pointerup", 2, 900);
  expect(onPlace).not.toHaveBeenCalled();
  await pointer("pointermove", 1, 160);
  expect(onPlace).toHaveBeenLastCalledWith("plate", { x: 110, y: 100, w: 200, h: 200 });
});

it("lets go when the browser takes the pointer away", async () => {
  await pointer("pointerdown", 1, 150);
  await pointer("pointermove", 1, 160);
  await pointer("lostpointercapture", 1, 160);
  expect(onDragEnd).toHaveBeenCalledOnce();
  await pointer("pointermove", 1, 400);
  expect(onPlace).toHaveBeenCalledOnce();
});

it("takes the layer one sees, not the empty plate over it", async () => {
  await pointer("pointerdown", 1, 400);
  expect(onSelect).toHaveBeenCalledExactlyOnceWith("under");
});
