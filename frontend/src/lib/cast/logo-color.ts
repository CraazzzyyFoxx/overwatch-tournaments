import { loadCanvasImage } from "@/lib/canvas-image";

/** The picture is looked at this small: a logo's colour is in its large parts. */
const SIZE = 64;
const HUES = 24;
/** Greys and near-blacks have no colour to speak of. */
const MIN_SATURATION = 0.35;
const MIN_VALUE = 0.3;
/** A colour on less of the picture than this is a speck, not the logo's. */
const MIN_SHARE = 0.02;

/** The colour a picture is mostly painted with, from its RGBA pixels, as `#rrggbb`; `null` for a black and white one. */
export function strongestColor(pixels: Uint8ClampedArray): string | null {
  const hues = Array.from({ length: HUES }, () => ({ r: 0, g: 0, b: 0, weight: 0, count: 0 }));
  for (let at = 0; at < pixels.length; at += 4) {
    const [r, g, b, alpha] = [pixels[at] / 255, pixels[at + 1] / 255, pixels[at + 2] / 255, pixels[at + 3] / 255];
    const value = Math.max(r, g, b);
    const spread = value - Math.min(r, g, b);
    if (alpha < 0.5 || value < MIN_VALUE || spread / value < MIN_SATURATION) continue;
    const sector = value === r ? ((g - b) / spread + 6) % 6 : value === g ? (b - r) / spread + 2 : (r - g) / spread + 4;
    const hue = hues[Math.floor((sector / 6) * HUES) % HUES];
    const weight = (spread / value) * value * alpha;
    hue.r += r * weight;
    hue.g += g * weight;
    hue.b += b * weight;
    hue.weight += weight;
    hue.count += 1;
  }
  const large = hues.filter(({ count }) => count >= (pixels.length / 4) * MIN_SHARE);
  if (large.length === 0) return null;
  const best = large.reduce((most, hue) => (hue.weight > most.weight ? hue : most));
  const channel = (sum: number) =>
    Math.round((sum / best.weight) * 255)
      .toString(16)
      .padStart(2, "0");
  return `#${channel(best.r)}${channel(best.g)}${channel(best.b)}`;
}

/** The colour of a community that has not set one, taken from its logo. `null` when the logo has none or does not load. */
export async function logoColor(url: string, signal: AbortSignal): Promise<string | null> {
  const image = await loadCanvasImage(url, signal);
  if (!image) return null;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = SIZE;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  if (!context) return null;
  context.drawImage(image, 0, 0, SIZE, SIZE);
  return strongestColor(context.getImageData(0, 0, SIZE, SIZE).data);
}
