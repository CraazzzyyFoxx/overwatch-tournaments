import { readFile } from "node:fs/promises";
import { join, normalize } from "node:path";

import sharp, { type OverlayOptions } from "sharp";

import { SITE_URL_OBJ } from "@/config/site";

import { dominantHue, hsl } from "./palette";

/**
 * Art for the share cards, composed by `sharp` before Satori sees it: Satori has no blend modes, clips an image but
 * not a box with children, and would inline a 3.6 MB cover (or an 8000 px icon) at full size.
 */

const FETCH_TIMEOUT_MS = 5_000;
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;
/** A small file can unpack into gigabytes; the largest honest one seen here is an 8000 px icon. */
const MAX_SOURCE_PIXELS = 100_000_000;
/** Scaled pieces kept per process. Media URLs are content-hashed, so an entry never goes stale. */
const MAX_CACHED = 64;

const cache = new Map<string, Promise<string | null>>();

function cached(key: string, make: () => Promise<string | null>): Promise<string | null> {
  const hit = cache.get(key);
  if (hit) return hit;
  const made = make()
    .catch((error) => {
      console.error(`share card: art failed (${key}):`, error);
      return null;
    })
    .then((value) => {
      // A source that was down for a moment must not stay missing until the next deploy.
      if (value === null) cache.delete(key);
      return value;
    });
  cache.set(key, made);
  if (cache.size > MAX_CACHED) cache.delete(cache.keys().next().value as string);
  return made;
}

/** The bytes behind a stored image path: a file of `public/` when it is site-relative, a download otherwise. */
async function source(path: string): Promise<Buffer> {
  if (!path.startsWith("http")) {
    const local = normalize(path.split("?")[0]);
    if (!local.startsWith("/") || local.includes("..")) throw new Error("not a site path");
    const bytes = await readFile(join(process.cwd(), "public", local)).catch(() => null);
    if (bytes) return bytes;
  }
  const response = await fetch(new URL(path, SITE_URL_OBJ), {
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    cache: "no-store"
  });
  if (!response.ok || !response.body) throw new Error(`HTTP ${response.status}`);
  // Counted while it arrives: the length header may be absent, and says nothing about a compressed answer.
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_SOURCE_BYTES) throw new Error("image too large");
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const open = async (path: string) => sharp(await source(path), { limitInputPixels: MAX_SOURCE_PIXELS });

const jpeg = (bytes: Buffer) => `data:image/jpeg;base64,${bytes.toString("base64")}`;
const png = (bytes: Buffer) => `data:image/png;base64,${bytes.toString("base64")}`;

const svg = (w: number, h: number, body: string) =>
  Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">${body}</svg>`);

interface Fade {
  plate: string;
  /** Rows between which the art dissolves into the plate at the bottom, where the names are. */
  bottom?: [number, number];
  /** Depth of the same fade at the top: a heading lies on the art itself and needs no box. */
  top?: number;
}

function fades(w: number, h: number, { plate, bottom, top }: Fade): OverlayOptions[] {
  const layers: string[] = [];
  if (bottom) {
    layers.push(
      `<defs><linearGradient id="b" x1="0" y1="${bottom[0]}" x2="0" y2="${bottom[1]}" gradientUnits="userSpaceOnUse">` +
        `<stop offset="0" stop-color="${plate}" stop-opacity="0"/><stop offset="1" stop-color="${plate}"/>` +
        `</linearGradient></defs><rect width="100%" height="100%" fill="url(#b)"/>`
    );
  }
  if (top) {
    layers.push(
      `<defs><linearGradient id="t" x1="0" y1="0" x2="0" y2="${top}" gradientUnits="userSpaceOnUse">` +
        `<stop offset="0" stop-color="${plate}" stop-opacity="0.96"/><stop offset="0.5" stop-color="${plate}" stop-opacity="0.8"/>` +
        `<stop offset="1" stop-color="${plate}" stop-opacity="0"/></linearGradient></defs>` +
        `<rect width="100%" height="${top}" fill="url(#t)"/>`
    );
  }
  return layers.map((body) => ({ input: svg(w, h, body), left: 0, top: 0 }));
}

/** A picture scaled to cover its box. `focus` keeps the busiest part in a narrow crop instead of the centre. */
export function cover(path: string, w: number, h: number, { focus = false } = {}): Promise<string | null> {
  return cached(`cover:${path}:${w}x${h}:${focus}`, async () =>
    jpeg(
      await (await open(path))
        .resize(w, h, { fit: "cover", position: focus ? sharp.strategy.attention : "centre" })
        .flatten({ background: "#000" })
        .jpeg({ quality: 88 })
        .toBuffer()
    )
  );
}

/** A small picture with its transparency: an icon, a crest, a team logo. The first frame of an animated one. */
export function icon(path: string, size: number, fit: "cover" | "contain" = "cover"): Promise<string | null> {
  return cached(`icon:${path}:${size}:${fit}`, async () =>
    png(await (await open(path)).resize(size, size, { fit, background: "#0000" }).png().toBuffer())
  );
}

/** Art washed with one colour, for a map that has to look like the community's or a team's own. */
export function wash(
  path: string,
  w: number,
  h: number,
  { hue, position = "centre", ...fade }: Fade & { hue: number; position?: "centre" | "left" | "right" }
): Promise<string | null> {
  const key = `wash:${path}:${w}x${h}:${Math.round(hue)}:${position}:${fade.bottom}:${fade.top}`;
  return cached(key, async () => {
    const color = hsl(hue, 90, 50);
    return jpeg(
      await (await open(path))
        .resize(w, h, { fit: "cover", position })
        .flatten({ background: "#000" })
        .composite([
          { input: svg(w, h, `<rect width="100%" height="100%" fill="${color}"/>`), blend: "soft-light" },
          { input: svg(w, h, `<rect width="100%" height="100%" fill="${color}" fill-opacity="0.28"/>`) },
          ...fades(w, h, fade)
        ])
        .jpeg({ quality: 88 })
        .toBuffer()
    );
  });
}

export interface Figure {
  path: string;
  /** Side of the square portrait, and where its top left corner goes; it may hang over the panel's edges. */
  size: number;
  left: number;
  top: number;
  flip?: boolean;
  /** The side that dissolves instead of ending in a straight edge. */
  soft?: "left" | "right";
}

async function figureLayer(figure: Figure, w: number, h: number): Promise<OverlayOptions> {
  const { path, size, left, top, flip, soft } = figure;
  const portrait = (await open(path))
    .ensureAlpha()
    .resize(size, size, { fit: "cover", kernel: "lanczos3" })
    .sharpen({ sigma: 0.8 });
  let bytes = await (flip ? portrait.flop() : portrait).png().toBuffer();
  if (soft) {
    const [from, to] = soft === "right" ? [0.62, 0.98] : [0.38, 0.02];
    const mask = svg(
      size,
      size,
      `<defs><linearGradient id="m" x1="${from}" x2="${to}"><stop offset="0" stop-color="#fff"/>` +
        `<stop offset="1" stop-color="#fff" stop-opacity="0"/></linearGradient></defs>` +
        `<rect width="100%" height="100%" fill="url(#m)"/>`
    );
    bytes = await sharp(bytes).composite([{ input: mask, blend: "dest-in" }]).png().toBuffer();
  }
  // `composite` refuses a layer that sticks out of the picture, so only the visible part goes in.
  const x = Math.max(0, -left);
  const y = Math.max(0, -top);
  const visible = {
    left: x,
    top: y,
    width: Math.min(size - x, w - Math.max(0, left)),
    height: Math.min(size - y, h - Math.max(0, top))
  };
  return {
    input: await sharp(bytes).extract(visible).png().toBuffer(),
    left: Math.max(0, left),
    top: Math.max(0, top)
  };
}

/** A gradient of one hue with a portrait on it, or the gradient alone when there is no portrait to show. */
export async function panel(
  w: number,
  h: number,
  { hue, figure, gray = false, ...fade }: Fade & { hue: number; figure?: Figure; gray?: boolean }
): Promise<string | null> {
  const key = `panel:${JSON.stringify([figure ?? null, w, h, Math.round(hue), gray, fade])}`;
  return cached(key, async () => {
    const portrait = figure
      ? await figureLayer(figure, w, h).catch((error) => {
          console.error(`share card: portrait failed (${figure.path}):`, error);
          cache.delete(key);
          return null;
        })
      : null;
    const base = svg(
      w,
      h,
      `<defs><linearGradient id="g" gradientTransform="rotate(90)"><stop offset="0" stop-color="${hsl(hue, 78, 50)}"/>` +
        `<stop offset="1" stop-color="${hsl(hue, 70, 24)}"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>`
    );
    const composed = await sharp(base)
      .composite([...(portrait ? [portrait] : []), ...fades(w, h, fade)])
      .png()
      .toBuffer();
    const finished = sharp(composed);
    if (gray) finished.modulate({ saturation: 0.12, brightness: 0.72 });
    return jpeg(await finished.jpeg({ quality: 90 }).toBuffer());
  });
}

/** Whether a picture is large enough to be cropped to a tall strip and stay sharp. */
export async function isLarge(path: string): Promise<boolean> {
  const size = await cached(`size:${path}`, async () => String((await (await open(path)).metadata()).height));
  return Number(size ?? 0) >= 600;
}

const hues = new Map<string, number | null>();

/**
 * The hue of a picture: of a cover's `edge`, where the plate cuts it and has to continue it, or of the `whole` of a
 * badge. `null`: grey or unreadable.
 */
export async function artHue(path: string, part: "edge" | "whole"): Promise<number | null> {
  const known = hues.get(path);
  if (known !== undefined) return known;
  try {
    const small = await (await open(path)).resize(48, 27, { fit: "cover" }).flatten({ background: "#000" }).png().toBuffer();
    const region = part === "edge" ? { left: 6, top: 0, width: 16, height: 27 } : { left: 0, top: 0, width: 48, height: 27 };
    const hue = dominantHue(await sharp(small).extract(region).removeAlpha().raw().toBuffer());
    if (hues.size > 500) hues.clear();
    hues.set(path, hue);
    return hue;
  } catch (error) {
    console.error(`share card: colour unreadable (${path}):`, error);
    return null;
  }
}
