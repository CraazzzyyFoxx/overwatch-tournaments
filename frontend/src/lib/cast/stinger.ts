import { loadCanvasImage } from "@/lib/canvas-image";
import type { CastShades } from "@/lib/cast/palette";
import { CAST_HEIGHT, CAST_WIDTH } from "@/lib/cast/scenes";
import type { CastAsset, CastStyleDocument } from "@/types/cast.types";

/** The doors, in seconds: they are shut, OBS changes the scene behind them, they start to open, they are gone. */
const SHUT = 0.25;
const CHANGE = 0.75;
const OPEN = 1.25;
export const DOORS_END = 1.5;
const FPS = 60;

/** Their edges follow the site's diagonal, one across for every five down: half of that on each side of the middle. */
const SLOPE = CAST_HEIGHT / 10;
/** The room for the picture between them, and how far a small one is enlarged. */
const PICTURE = { w: 560, h: 270, enlarged: 2 };

type Style = Readonly<{ document: CastStyleDocument; assets: readonly CastAsset[] }>;

/** The uploaded file a style names for its transition: a video is the whole of it, a picture its middle. */
export const stingerAsset = ({ document, assets }: Style): CastAsset | null =>
  assets.find(({ id }) => id === document.transition.asset_id) ?? null;

/** Milliseconds from the start of the transition: OBS changes the scene, and the new one comes into sight. */
export function stingerMoments(style: Style): { change: number; reveal: number } {
  if (stingerAsset(style)?.kind !== "video") return { change: CHANGE * 1000, reveal: OPEN * 1000 };
  // When a video uncovers the scene only its author knows; it is not before the change.
  const change = style.document.transition.switch_ms;
  return { change, reveal: change };
}

/**
 * Named after what is in it. A changed transition is saved under a name of its own, not as "… (1)" beside the old one,
 * which the new scene file would then pick up.
 */
export function stingerFileName(slug: string, style: Style, shades: CastShades, logoUrl: string | null): string {
  const asset = stingerAsset(style);
  const { plate, dark, fill } = shades;
  const content = asset?.kind === "video" ? asset.url : [plate, dark, fill, asset?.url ?? logoUrl].join();
  let hash = 5381;
  for (const char of content) hash = (hash * 33) ^ char.codePointAt(0)!;
  return `owt-${slug}-transition-${(hash >>> 0).toString(36)}.webm`;
}

export interface DoorPicture {
  image: HTMLImageElement;
  /** The community's logo is often a plain square: its corners are rounded. */
  rounded: boolean;
}

/** What stands between the doors; `null` for a community without a logo. Fails when there is one and it does not load. */
export async function loadDoorPicture(
  asset: CastAsset | null,
  logoUrl: string | null,
  signal: AbortSignal
): Promise<DoorPicture | null> {
  const url = asset?.url ?? logoUrl;
  if (!url) return null;
  const image = await loadCanvasImage(url, signal);
  if (!image) throw new Error(`The picture of the transition did not load: ${url}`);
  return { image, rounded: asset === null };
}

const span = (t: number, from: number, to: number) => Math.min(1, Math.max(0, (t - from) / (to - from)));

/** The doors `t` seconds in, on a canvas of a scene's size. What they do not cover stays see-through. */
export function drawDoors(
  context: CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D,
  t: number,
  shades: CastShades,
  picture: DoorPicture | null
): void {
  context.clearRect(0, 0, CAST_WIDTH, CAST_HEIGHT);
  // Fast at first when they shut, slow at first when they open.
  const open = t < OPEN ? (1 - span(t, 0, SHUT)) ** 3 : span(t, OPEN, DOORS_END) ** 3;
  // Shut, they overlap: two smooth edges that only touch let the scene shine through.
  const gap = open === 0 ? -1 : open * (CAST_WIDTH / 2 + SLOPE);
  const fill = context.createLinearGradient(0, CAST_HEIGHT * 0.35, CAST_WIDTH, CAST_HEIGHT * 0.65);
  fill.addColorStop(0, shades.plate);
  fill.addColorStop(0.45, shades.dark);
  fill.addColorStop(1, shades.fill);
  context.fillStyle = fill;
  for (const [left, right] of [
    [-CAST_WIDTH, CAST_WIDTH / 2 - gap],
    [CAST_WIDTH / 2 + gap, CAST_WIDTH * 2]
  ]) {
    context.beginPath();
    context.moveTo(left + SLOPE, 0);
    context.lineTo(right + SLOPE, 0);
    context.lineTo(right - SLOPE, CAST_HEIGHT);
    context.lineTo(left - SLOPE, CAST_HEIGHT);
    context.fill();
  }

  const shown = Math.min(span(t, 0.35, 0.53), 1 - span(t, 1.03, 1.22));
  if (!picture || shown === 0) return;
  const { naturalWidth, naturalHeight } = picture.image;
  const grown = 0.92 + 0.08 * (1 - (1 - span(t, 0.35, 0.65)) ** 3);
  const scale = grown * Math.min(PICTURE.w / naturalWidth, PICTURE.h / naturalHeight, PICTURE.enlarged);
  const [w, h] = [naturalWidth * scale, naturalHeight * scale];
  const [x, y] = [(CAST_WIDTH - w) / 2, (CAST_HEIGHT - h) / 2];
  context.save();
  context.globalAlpha = shown;
  context.imageSmoothingQuality = "high";
  context.beginPath();
  context.roundRect(x, y, w, h, picture.rounded ? Math.min(w, h) * 0.2 : 0);
  context.clip();
  context.drawImage(picture.image, x, y, w, h);
  context.restore();
}

/** The transition as a file for OBS. Fails without its picture or video, and in a browser that cannot encode it. */
export async function makeStinger(style: Style, shades: CastShades, logoUrl: string | null): Promise<Blob> {
  const asset = stingerAsset(style);
  if (asset?.kind === "video") {
    const response = await fetch(asset.url);
    if (!response.ok) throw new Error(`The video of the transition answered ${response.status}`);
    return response.blob();
  }
  const picture = await loadDoorPicture(asset, logoUrl, new AbortController().signal);
  // Loaded on demand: only somebody who sets OBS up needs an encoder.
  const { BufferTarget, CanvasSource, Output, QUALITY_VERY_HIGH, WebMOutputFormat } = await import("mediabunny");
  const canvas = new OffscreenCanvas(CAST_WIDTH, CAST_HEIGHT);
  const context = canvas.getContext("2d")!;
  const output = new Output({ format: new WebMOutputFormat(), target: new BufferTarget() });
  const frames = new CanvasSource(canvas, { codec: "vp9", quality: QUALITY_VERY_HIGH, alpha: "keep" });
  output.addVideoTrack(frames, { frameRate: FPS });
  await output.start();
  for (let frame = 0; frame <= DOORS_END * FPS; frame += 1) {
    drawDoors(context, frame / FPS, shades, picture);
    await frames.add(frame / FPS, 1 / FPS);
  }
  await output.finalize();
  return new Blob([output.target.buffer!], { type: "video/webm" });
}
