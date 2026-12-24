import { TEMPLATE_DOCUMENT } from "@/lib/cast/template";
import type { CastLayer, CastSceneKey, CastStyleDocument } from "@/types/cast.types";

/** What `castLayerPath` puts after the scene's address. */
export interface CastPageQuery {
  /** One layer instead of the whole scene. */
  layer: string | null;
  /** Always this tournament instead of the one on air. */
  tournamentId: number | null;
}

export interface Size {
  w: number;
  h: number;
}

/** A workspace or tournament id as an address spells it. */
export function idOf(value: string): number | null {
  return /^[1-9]\d{0,14}$/.test(value) ? Number(value) : null;
}

/** `null` for an address nobody could have copied from us: a parameter given twice, or a wrong value. */
export function parseCastPageQuery(query: Record<string, string | string[] | undefined>): CastPageQuery | null {
  const { layer = null, tournament = null } = query;
  if (Array.isArray(layer) || Array.isArray(tournament)) return null;
  const tournamentId = tournament === null ? null : idOf(tournament);
  if (tournament !== null && tournamentId === null) return null;
  // The same rule a stored layer's id follows (`CastLayer.id` in stream-service).
  if (layer !== null && !/^[a-z0-9-]{1,40}$/.test(layer)) return null;
  return { layer, tournamentId };
}

/** Draws the same thing under another id. Uploads and shapes stand for nothing but themselves. */
function isSameThing(layer: CastLayer, sample: CastLayer): boolean {
  if (layer.type !== sample.type || layer.type === "shape" || layer.type === "media") return false;
  const { side, source, text } = sample as Partial<Record<"side" | "source" | "text", string>>;
  const own = layer as typeof sample & { side?: string; source?: string; text?: string };
  return own.side === side && own.source === source && own.text === text;
}

/**
 * The layer an address names. An address outlives the style it was copied from,
 * so when the style on air has no such id, its layer that shows the same thing
 * stands in, and the template's own when there is none. Shown even when the
 * scene hides it: hiding it there is how a community moves it to a source of its own.
 */
export function findCastLayer(document: CastStyleDocument, scene: CastSceneKey, id: string): CastLayer | null {
  const named = (layers: readonly CastLayer[]) =>
    layers.find((layer) => layer.id === id) ?? layers.find((layer) => layer.type === id);
  const { layers } = document.scenes[scene];
  const sample = named(TEMPLATE_DOCUMENT.scenes[scene].layers);
  const found = named(layers) ?? (sample && layers.find((layer) => isSameThing(layer, sample))) ?? sample;
  return found ? { ...found, hidden: false } : null;
}

export interface PlacedCastLayer {
  layer: CastLayer;
  /** The canvas it is drawn on, before `scale`. */
  canvas: Size;
  scale: number;
}

/**
 * One layer in a window of its own. A bracket is laid out for the window, and
 * for at least `floor` where the page may scroll; anything else keeps the
 * proportions it was drawn with and is scaled to fit.
 */
export function placeCastLayer(layer: CastLayer, window: Size, floor: Size | null): PlacedCastLayer {
  if (layer.type === "bracket") {
    const canvas = { w: Math.max(window.w, floor?.w ?? 0), h: Math.max(window.h, floor?.h ?? 0) };
    return { layer: { ...layer, x: 0, y: 0, ...canvas }, canvas, scale: 1 };
  }
  const scale = Math.min(window.w / layer.w, window.h / layer.h);
  return {
    layer: { ...layer, x: 0, y: 0 },
    // All of the window: a shadow or a tall letter may reach past the layer's box.
    canvas: { w: window.w / scale, h: window.h / scale },
    scale
  };
}
