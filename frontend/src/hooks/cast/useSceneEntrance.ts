"use client";

import { useEffect, useEffectEvent, useRef, type RefObject } from "react";

import { usePrefersReducedMotion } from "@/hooks/usePrefersReducedMotion";
import { watchObsTransition } from "@/lib/cast/obs";
import { OBS_TRANSITION_NAMES } from "@/lib/cast/scenes";
import { stingerMoments } from "@/lib/cast/stinger";
import type { CastAsset, CastStyleDocument } from "@/types/cast.types";

const OURS: readonly string[] = Object.values(OBS_TRANSITION_NAMES);
/** What OBS calls a change of scenes with nothing in between, in the languages our scene file is made in. */
const CUTS: readonly string[] = ["Cut", "Обрезка"];

const ENTRANCE_MS = 450;
/** How long after the first part the last one starts. */
const WAVE_MS = 1100;

/** The parts of a scene come in one after another, from the top left corner to the bottom right one. */
function enter(scene: HTMLElement, delay: number): Animation[] {
  const area = scene.getBoundingClientRect();
  // Marked by `LayerFrame`.
  return [...scene.querySelectorAll('[data-enter="whole"], [data-enter="rows"] > *')].map((part) => {
    const { left, top } = part.getBoundingClientRect();
    const turn = ((left - area.left) / area.width + (top - area.top) / area.height) / 2;
    return part.animate([{ opacity: 0, translate: "0 40px" }, {}], {
      duration: ENTRANCE_MS,
      delay: delay + WAVE_MS * Math.min(1, Math.max(0, turn)),
      easing: "cubic-bezier(0.2, 0.8, 0.2, 1)",
      fill: "backwards"
    });
  });
}

/**
 * Brings the parts of a scene in every time OBS puts it on. OBS tells that at
 * the start of its transition: behind ours they wait until the new scene comes
 * into sight.
 */
export function useSceneEntrance(
  scene: RefObject<HTMLElement | null>,
  style: Readonly<{ document: CastStyleDocument; assets: readonly CastAsset[] }>
): void {
  const reduced = usePrefersReducedMotion();
  /** `null` until OBS has told, and for good where it may not. */
  const transition = useRef<string | null>(null);
  useEffect(
    () => window.obsstudio && watchObsTransition(window.obsstudio, (name) => void (transition.current = name)),
    []
  );

  /** The last entrance. */
  const entrance = useRef<Animation[]>([]);
  const onActive = useEffectEvent(({ detail }: CustomEvent<{ active: boolean }>) => {
    // A scene left in the middle of it and put on again by a cut would come back without its parts.
    for (const part of entrance.current) part.cancel();
    entrance.current = [];
    const name = transition.current;
    // After a cut OBS shows the last picture of the source for a moment: the parts would be there, go and come again.
    if (!detail.active || name === null || CUTS.includes(name) || reduced || !style.document.motion) return;
    entrance.current = enter(scene.current!, OURS.includes(name) ? stingerMoments(style).reveal : 0);
  });
  useEffect(() => {
    const listen = (event: Event) => onActive(event as CustomEvent<{ active: boolean }>);
    window.addEventListener("obsSourceActiveChanged", listen);
    return () => window.removeEventListener("obsSourceActiveChanged", listen);
  }, []);
}
