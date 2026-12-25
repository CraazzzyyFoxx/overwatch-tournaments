// @vitest-environment happy-dom
import { act, useRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { ObsStudio } from "@/lib/cast/obs";
import { stingerMoments } from "@/lib/cast/stinger";
import { TEMPLATE_DOCUMENT } from "@/lib/cast/template";

import { useSceneEntrance } from "./useSceneEntrance";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const style = { document: TEMPLATE_DOCUMENT, assets: [] };
const { reveal } = stingerMoments(style);
/** Parts by the place they stand at, in pixels of a scene 1000 by 1000. */
const PLACES: Record<string, [left: number, top: number]> = { title: [0, 0], first: [100, 500], second: [700, 500] };

function Scene({ motion }: Readonly<{ motion: boolean }>) {
  const scene = useRef<HTMLDivElement>(null);
  useSceneEntrance(scene, { ...style, document: { ...style.document, motion } });
  return (
    <div ref={scene}>
      <div id="ground" />
      <div id="title" data-enter="whole" />
      <div id="maps" data-enter="rows">
        <div id="first" />
        <div id="second" />
      </div>
    </div>
  );
}

let root: Root;
let host: HTMLElement;
/** When each part starts, by its id. */
let starts: Record<string, number>;
/** The parts told to be in their place at once. */
let cancelled: string[];

async function open(transition: string, { level = 4, motion = true } = {}) {
  window.obsstudio = {
    getControlLevel: (callback) => callback(level),
    getCurrentTransition: (callback) => callback(transition)
  } as ObsStudio;
  await act(async () => root.render(<Scene motion={motion} />));
}
const putOn = (active = true) =>
  window.dispatchEvent(new CustomEvent("obsSourceActiveChanged", { detail: { active } }));

beforeEach(() => {
  starts = {};
  cancelled = [];
  Element.prototype.animate = function (this: Element, _frames, options) {
    starts[this.id] = (options as KeyframeAnimationOptions).delay as number;
    return { cancel: () => void cancelled.push(this.id) } as Animation;
  };
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const [left, top] = PLACES[this.id] ?? [0, 0];
    return { left, top, width: 1000, height: 1000 } as DOMRect;
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  delete window.obsstudio;
  vi.restoreAllMocks();
});

it("waits behind our transition until the scene comes into sight, then goes from the top left to the bottom right", async () => {
  await open("Kacheli Переход");
  putOn();
  expect(Object.keys(starts)).toEqual(["title", "first", "second"]);
  expect(starts.title).toBe(reveal);
  expect(starts.first).toBeGreaterThan(starts.title);
  expect(starts.second).toBeGreaterThan(starts.first);
});

it("does not leave parts hidden in a scene that went off before they came in", async () => {
  await open("Kacheli Переход");
  putOn();
  expect(cancelled).toEqual([]);
  putOn(false);
  expect(cancelled).toEqual(["title", "first", "second"]);
});

it("does not keep the scene empty behind another transition", async () => {
  await open("Fade");
  putOn();
  expect(starts.title).toBe(0);
});

it.each([
  ["a cut, which shows the scene before the page can hide anything", "Cut", {}, true],
  ["a transition OBS does not let the page read", "Fade", { level: 1 }, true],
  ["a style without motion", "Fade", { motion: false }, true],
  ["a scene that goes off", "Fade", {}, false]
])("leaves the parts where they are for %s", async (_case, transition, page, active) => {
  await open(transition, page);
  putOn(active);
  expect(starts).toEqual({});
});
