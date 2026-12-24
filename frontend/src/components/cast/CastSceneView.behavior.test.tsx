// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { CastData } from "@/hooks/cast/useCastData";
import ru from "@/i18n/messages/ru.json";
import { buildSampleCastData } from "@/lib/cast/sample";
import { BLANK_DOCUMENT, createLayer } from "@/lib/cast/template";
import type { CastAsset, CastBox, CastBracketLayer, CastLayer, CastTextLayer } from "@/types/cast.types";

import { CastSceneView } from "./CastSceneView";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const START = Date.parse("2026-01-01T12:00:00Z");
const box: CastBox = { fill: "#ff0000", fill_to: null, angle: 90, radius: 0, lean: "none", fade: "none", fade_size: 45 };
const nothing: CastData = {
  workspace: { id: 5, name: "GNC", logoUrl: null, color: null },
  tournament: null,
  stage: "",
  match: null,
  next: null,
  bracket: null,
  pauseUntil: null
};

let root: Root;
let host: HTMLElement;
const draw = (layers: CastLayer[], data: CastData, size?: { w: number; h: number }, assets: CastAsset[] = []) =>
  act(() =>
    root.render(
      <NextIntlClientProvider locale="ru" messages={ru} timeZone="UTC">
        <CastSceneView scene={{ background: null, layers }} document={BLANK_DOCUMENT} assets={assets} data={data} size={size} />
      </NextIntlClientProvider>
    )
  );
/** The layers on the canvas. */
const drawn = () => host.querySelector("style")!.nextElementSibling!.children;

beforeEach(() => {
  vi.useFakeTimers({ now: START });
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: Object.assign(new EventTarget(), { ready: Promise.resolve() })
  });
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  vi.useRealTimers();
});

it("leaves no empty plate where a layer has nothing to show", () => {
  draw(
    [
      createLayer("text", { id: "text", text: "{timer}", box }),
      createLayer("media", { id: "media", asset_id: 9, box }),
      createLayer("picture", { id: "picture", source: "cover", box }),
      createLayer("bans", { id: "bans", box }),
      createLayer("series", { id: "series", box }),
      createLayer("board", { id: "board", box }),
      createLayer("roster", { id: "roster", box }),
      createLayer("bracket", { id: "bracket", box }),
      createLayer("sponsors", { id: "sponsors", box })
    ],
    nothing
  );
  expect(drawn()).toHaveLength(0);
});

it("draws a shape, which is nothing but its plate", () => {
  draw([createLayer("shape", { id: "shape", box })], nothing);
  expect(drawn()).toHaveLength(1);
});

it("takes the plate of a timer away with the timer, and shows the right time the moment the page is seen", () => {
  draw([createLayer("text", { id: "timer", text: "{timer}", box })], { ...nothing, pauseUntil: START + 300_000 });
  expect(drawn()[0].textContent).toBe("5:00");

  // Hidden: the clock went on, the page's timers did not.
  vi.setSystemTime(START + 200_000);
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  expect(drawn()[0].textContent).toBe("1:40");

  vi.setSystemTime(START + 301_000);
  act(() => void document.dispatchEvent(new Event("visibilitychange")));
  expect(drawn()).toHaveLength(0);
});

const sample = buildSampleCastData({
  workspace: null,
  maps: [],
  heroes: [],
  metadata: null,
  grid: null,
  until: START,
  t: ((key: string) => key) as never,
  roundLabel: (round) => `Round ${round}`
});

it("draws nothing in a team's colour while there is no match, text included", () => {
  const event = createLayer("text", { id: "event", text: "Winter Cup" }) as CastTextLayer;
  const layers: CastLayer[] = [
    createLayer("shape", { id: "one", box: { ...box, fill: "a-plate" } }),
    createLayer("shape", { id: "two", box: { ...box, fill_to: "b" } }),
    { ...event, style: { ...event.style, color: "a-body" } },
    createLayer("shape", { id: "three", box: { ...box, fill: "event-plate" } })
  ];
  draw(layers, nothing);
  expect(drawn()).toHaveLength(1);
  draw(layers, sample);
  expect(drawn()).toHaveLength(4);
});

it("draws one layer alone in a canvas of its own size", () => {
  draw([createLayer("shape", { id: "shape", x: 0, y: 0, w: 640, h: 360, box })], nothing, { w: 640, h: 360 });
  const canvas = host.querySelector("style")!.nextElementSibling as HTMLElement;
  expect([canvas.style.width, canvas.style.height]).toEqual(["640px", "360px"]);
});

const bracketLayer = (patch: Partial<CastBracketLayer> = {}) =>
  ({ ...createLayer("bracket", { id: "bracket" }), ...patch }) as CastBracketLayer;
const rowsOf = (match: number) =>
  [...host.querySelectorAll(`[data-match-id="${match}"] [data-part="row"]`)].map((row) => row.textContent);

it("shows the caster's score of the match on air in the bracket, and the bracket's own of the others", () => {
  draw([bracketLayer()], { ...sample, match: { ...sample.match!, score: { a: 3, b: 2 } } });
  expect(rowsOf(7)).toEqual(["Comet3", "Falcon2"]);
  expect(rowsOf(1)).toEqual(["Comet2", "Drift0"]);
});

it("marks the match after the break and leaves its score as the bracket has it", () => {
  const { bracket, match } = sample;
  draw([bracketLayer()], {
    ...sample,
    match: { ...match!, upNext: true, score: { a: 9, b: 9 } },
    bracket: { ...bracket!, air: { encounterId: null, nextEncounterId: 7 } }
  });
  expect(host.querySelector("[data-air]")?.getAttribute("data-air")).toBe("nextOnAir");
  expect(rowsOf(7)).toEqual(["Comet2", "Falcon2"]);
});

const tables: CastData = (() => {
  const row = (teamId: number, name: string, points: number) => ({
    teamId,
    position: teamId,
    name,
    record: "1–0–1",
    points,
    pictureUrl: null
  });
  return {
    ...sample,
    bracket: {
      ...sample.bracket!,
      layout: null,
      groups: [
        { id: 1, name: "Группа A", rows: [row(1, "Comet", 2.5), row(3, "Pixel", 1)] },
        { id: 2, name: "Группа B", rows: [row(2, "Falcon", 2)] }
      ]
    }
  };
})();

it("draws the tables of a stage without a bracket, the two teams told apart", () => {
  draw([bracketLayer()], tables);
  expect([...host.querySelectorAll('[data-part="round"]')].map((name) => name.textContent)).toEqual(["Группа A", "Группа B"]);
  const rows = [...host.querySelectorAll<HTMLElement>('[data-part="row"]')];
  expect(rows.map(({ dataset, textContent }) => [dataset.side, textContent])).toEqual([
    ["a", "1Comet1–0–12,5"],
    [undefined, "3Pixel1–0–11"],
    ["b", "2Falcon1–0–12"]
  ]);
});

const own = { live_color: "#fff3d6", rounds_color: "#a0ffa0", live_asset_id: 4 } as const;
const plate = { id: 4, kind: "image", url: "https://cdn.example/plate.png" } as CastAsset;
const colorOf = (element: Element) =>
  element.closest<HTMLElement>('[style*="color:"]')?.style.color ?? null;
/** The innermost element that holds a text. */
const saying = (text: string) => [...host.querySelectorAll("*")].findLast((element) => element.textContent === text)!;

it("writes rounds and the match on air on its own picture in their own colours, in the tree", () => {
  draw([bracketLayer(own)], sample, undefined, [plate]);
  const { style } = host.querySelector<HTMLElement>('[style*="--cast-ink"]')!;
  expect(style.getPropertyValue("--cast-live-ink")).toBe("#fff3d6");
  expect(style.getPropertyValue("--cast-rounds-ink")).toBe("#a0ffa0");
  expect(style.getPropertyValue("--cast-ink")).toBe("#ffffff");
});

it("does the same in the tables: names and captions on the scene, the two teams on the picture", () => {
  draw([bracketLayer(own)], tables, undefined, [plate]);
  expect(["Группа A", "Очки", "Comet", "2,5", "Pixel"].map((text) => colorOf(saying(text)))).toEqual([
    "#a0ffa0",
    "#a0ffa0",
    "#fff3d6",
    "#fff3d6",
    "#ffffff"
  ]);
});

it("keeps names and scores inside the rows of a card, whatever size the style asks for", () => {
  const layer = bracketLayer();
  draw([{ ...layer, style: { ...layer.style, size: 600 } }], sample);
  const size = parseFloat(host.querySelector<HTMLElement>('[style*="--cast-ink"]')!.style.getPropertyValue("--cast-size"));
  // The line of a name is 1.3 of its size, a row of a card 30 high.
  expect(size * 1.3).toBeLessThanOrEqual(30.01);
  expect(size).toBeGreaterThan(20);
});

it("names the stage without a match and without the bracket", () => {
  draw([createLayer("text", { id: "stage", text: "{stage}", box })], { ...nothing, stage: "Плей-офф" });
  expect(drawn()[0].textContent).toBe("Плей-офф");
});
