// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, useEffect } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { castShades } from "@/lib/cast/palette";
import { HOLD_MS } from "@/lib/cast/scene-change";
import { DOORS_END, stingerMoments } from "@/lib/cast/stinger";
import { themeDocument } from "@/lib/cast/template";
import type { CastAsset } from "@/types/cast.types";

import { Stage } from "./Stage";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const style = { document: themeDocument("arena"), assets: [] };
const shades = castShades("#e42134");
const { change } = stingerMoments(style);

/** Scenes that have nothing to draw yet. */
const loading = new Set<string>();
function Scene({ name, there }: Readonly<{ name: string; there: () => void }>) {
  const isThere = !loading.has(name);
  useEffect(() => {
    if (isThere) there();
  });
  return <i data-scene={name} />;
}

let root: Root;
let host: HTMLElement;
let hidden: boolean;

const show = (name: string | null, look: { document: typeof style.document; assets: CastAsset[] } = style) =>
  act(async () =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <Stage show={name} style={look} shades={shades} logoUrl={null}>
          {(scene, there) => <Scene name={scene} there={there} />}
        </Stage>
      </QueryClientProvider>
    )
  );
/** In steps: React draws only between them. */
async function pass(ms: number) {
  for (let left = ms; left > 0; left -= 50) {
    await act(async () => void (await vi.advanceTimersByTimeAsync(Math.min(50, left))));
  }
}
const names = (seen: boolean) =>
  [...host.querySelectorAll<HTMLElement>("[data-scene]")]
    .filter((scene) => (scene.parentElement!.style.visibility !== "hidden") === seen)
    .map((scene) => scene.dataset.scene);

beforeEach(() => {
  vi.useFakeTimers({
    toFake: ["setTimeout", "clearTimeout", "requestAnimationFrame", "cancelAnimationFrame", "performance"]
  });
  Object.defineProperty(document, "fonts", { value: { ready: Promise.resolve() }, configurable: true });
  hidden = false;
  Object.defineProperty(document, "hidden", { get: () => hidden, configurable: true });
  loading.clear();
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
});

it("starts with its scene on, and puts the next one on once the transition covers the screen", async () => {
  await show("soon");
  expect(names(true)).toEqual(["soon"]);
  await show("match");
  expect([names(true), names(false)]).toEqual([["soon"], ["match"]]);
  await pass(change - 50);
  expect(names(true)).toEqual(["soon"]);
  await pass(100);
  expect([names(true), names(false)]).toEqual([["match"], []]);
});

it("stays shut over the old scene until the next one has something to draw", async () => {
  loading.add("rosters");
  await show("match");
  await show("rosters");
  await pass(change + HOLD_MS / 2);
  expect(names(true)).toEqual(["match"]);
  loading.clear();
  await show("rosters");
  await pass(150);
  expect(names(true)).toEqual(["rosters"]);
});

it("opens anyway when it never comes", async () => {
  loading.add("rosters");
  await show("match");
  await show("rosters");
  await pass(change + HOLD_MS + 50);
  expect(names(true)).toEqual(["rosters"]);
});

it("waits for a late scene behind a video of the community's own, also behind one that ends at the change", async () => {
  // happy-dom does not name the states.
  Object.assign(HTMLMediaElement, { HAVE_ENOUGH_DATA: 4 });
  const film = { id: 7, kind: "video", url: "/doors.webm" } as CastAsset;
  const own = { document: { ...style.document, transition: { asset_id: 7, switch_ms: 400 } }, assets: [film] };
  loading.add("rosters");
  await show("match", own);
  const video = host.querySelector("video")!;
  Object.defineProperties(video, { readyState: { value: 4 }, duration: { value: 0.4 }, paused: { value: true } });
  video.play = vi.fn(async () => undefined);
  await show("rosters", own);
  video.currentTime = 0.4;
  await pass(400 + HOLD_MS / 2);
  expect(names(true)).toEqual(["match"]);
  await pass(HOLD_MS);
  expect(names(true)).toEqual(["rosters"]);
  expect(video.play).toHaveBeenCalled();
  // Ready for the next change.
  expect(video.currentTime).toBe(0);
});

it("does not wait for the end of a video that has none", async () => {
  Object.assign(HTMLMediaElement, { HAVE_ENOUGH_DATA: 4 });
  const film = { id: 7, kind: "video", url: "/recorded.webm" } as CastAsset;
  const own = { document: { ...style.document, transition: { asset_id: 7, switch_ms: 400 } }, assets: [film] };
  await show("match", own);
  Object.defineProperties(host.querySelector("video")!, { readyState: { value: 4 }, duration: { value: Infinity } });
  for (const name of ["rosters", "pause"]) {
    await show(name, own);
    await pass(DOORS_END * 1000 + 100);
    expect(names(true)).toEqual([name]);
  }
});

it("takes everything off the screen, and brings a scene over the bare game", async () => {
  await show("match");
  await show(null);
  await pass(change + 50);
  expect([names(true), names(false)]).toEqual([[], []]);
  await pass(DOORS_END * 1000);
  await show("pause");
  await pass(change + 50);
  expect(names(true)).toEqual(["pause"]);
});

it("changes at once while nobody sees the page", async () => {
  await show("match");
  hidden = true;
  await show("result");
  expect([names(true), names(false)]).toEqual([["result"], []]);
});

it("obeys the last press: before the change at once, after it with one more transition", async () => {
  await show("match");
  await show("result");
  await pass(300);
  await show("bracket");
  await pass(change - 250);
  expect(names(true)).toEqual(["bracket"]);
  await show("pause");
  await pass(100);
  expect(names(true)).toEqual(["bracket"]);
  await pass(DOORS_END * 1000 + change);
  expect(names(true)).toEqual(["pause"]);
});

it("keeps the scene when the caster changes his mind in time", async () => {
  await show("match");
  await pass(100);
  await show("result");
  await pass(200);
  await show("match");
  await pass(DOORS_END * 1000 + 100);
  expect([names(true), names(false)]).toEqual([["match"], []]);
});
