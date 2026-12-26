"use client";

import { useMemo } from "react";

import { useCastBanner, type CastPlate } from "@/hooks/cast/useCastBanner";
import { castNeeds, castSourceOf, useCastData, type CastData } from "@/hooks/cast/useCastData";
import { pinCastState, type ReceivedCastState } from "@/hooks/cast/useCastState";
import { useCastStyle, type CastSceneStyle } from "@/hooks/cast/useCastStyle";
import { useHeldMatch } from "@/hooks/cast/useHeldMatch";
import { findCastLayer, type CastPageQuery } from "@/lib/cast/layer-page";
import type { CastLayer, CastScene, CastSceneKey } from "@/types/cast.types";

/** Scenes that are about one match and say nothing without it. */
const MATCH_SCENES: readonly CastSceneKey[] = ["match", "rosters", "bans", "result"];

export interface ScenePicture {
  scene: CastScene;
  /** The one layer that was asked for. */
  layer: CastLayer | null;
  style: CastSceneStyle;
  data: CastData;
  plate: CastPlate | null;
}

const WHOLE: CastPageQuery = { layer: null, tournamentId: null };

/**
 * What one scene of the broadcast shows now, or one layer of it. `undefined`
 * while it loads, `null` when there is nothing to show: no such layer, or a
 * scene about a match while there is none.
 */
export function useScenePicture(
  onAir: ReceivedCastState,
  scene: CastSceneKey,
  { layer: layerId, tournamentId }: CastPageQuery = WHOLE
): ScenePicture | null | undefined {
  const isMatchScene = MATCH_SCENES.includes(scene);
  // Held before it is pinned: a pinned state no longer tells that the broadcast went to another tournament.
  const held = useHeldMatch(onAir);
  const shown = isMatchScene ? held : onAir;
  const source = castSourceOf(tournamentId === null ? shown : pinCastState(shown, tournamentId));
  const style = useCastStyle(onAir, tournamentId);
  const layer = useMemo(
    () => (style && layerId !== null ? findCastLayer(style.document, scene, layerId) : null),
    [style, scene, layerId]
  );
  const layout: CastScene | null | undefined =
    layerId === null ? style?.document.scenes[scene] : layer && { background: null, backdrop: null, layers: [layer] };

  // Between matches the bracket is about the next one.
  const upNext = scene === "bracket" && source.encounterId === null && source.nextEncounterId !== null;
  const { data } = useCastData(
    upNext ? { ...source, encounterId: source.nextEncounterId, upNext } : source,
    layout ? castNeeds(layout) : []
  );

  // On somebody's page the picture belongs to the tournament, not to what is being said on air.
  const plate = useCastBanner(tournamentId === null ? onAir : null);

  if (!style) return undefined;
  if (!layout) return null;
  if (!data) return undefined;
  if (layer === null && isMatchScene && !data.match) return null;
  return { scene: layout, layer, style, data, plate };
}
