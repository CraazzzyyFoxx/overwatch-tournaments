/**
 * The colours of a share card. One hue, taken from the art, makes the whole set: a dark plate and the text on it.
 * No text is white, and every shade is chosen by luminance, so blue reads as bright as yellow does.
 */

export interface Palette {
  hue: number;
  /** The dark ground the text stands on, and what the art fades into. */
  plate: string;
  title: string;
  body: string;
  soft: string;
}

export function hsl(h: number, s: number, l: number): string {
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))))
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

/** `[hue 0..360, saturation 0..100, lightness 0..100]` of 0..255 channels. */
export function toHsl(red: number, green: number, blue: number): [number, number, number] {
  const [r, g, b] = [red / 255, green / 255, blue / 255];
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  const l = (max + min) / 2;
  if (d === 0) return [0, 0, l * 100];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h =
    max === r ? 60 * (((g - b) / d + 6) % 6) : max === g ? 60 * ((b - r) / d + 2) : 60 * ((r - g) / d + 4);
  return [h, s * 100, l * 100];
}

const channels = (hex: string) => [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16));

export const hexHue = (hex: string): number => {
  const [r, g, b] = channels(hex);
  return toHsl(r, g, b)[0];
};

function luminance(hex: string): number {
  const [r, g, b] = channels(hex).map((value) => {
    const v = value / 255;
    return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two hex colours. */
export function contrast(a: string, b: string): number {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

function shade(hue: number, saturation: number, target: number): string {
  let l = 45;
  while (l < 90 && luminance(hsl(hue, saturation, l)) < target) l += 1;
  return hsl(hue, saturation, l);
}

export const paletteOf = (hue: number): Palette => ({
  hue,
  plate: hsl(hue, 58, 10),
  title: shade(hue, 86, 0.44),
  body: shade(hue, 62, 0.5),
  soft: shade(hue, 42, 0.32)
});

const BIN = 15;

/** The hue that covers the largest area of raw RGB pixels; `null` for a grey picture. */
export function dominantHue(pixels: Uint8Array): number | null {
  const bins: number[] = new Array(360 / BIN).fill(0);
  const hues: number[] = [];
  for (let i = 0; i + 2 < pixels.length; i += 3) {
    const [h, s, l] = toHsl(pixels[i], pixels[i + 1], pixels[i + 2]);
    // Near-black, near-white and grey carry no colour of their own.
    if (l <= 10 || l >= 92 || s <= 18) continue;
    bins[Math.floor(h / BIN) % bins.length] += 1;
    hues.push(h);
  }
  if (hues.length === 0) return null;
  // A colour on a bin edge splits in two, so the neighbours count by half.
  const area = bins.map(
    (n, i) => n + (bins[(i + bins.length - 1) % bins.length] + bins[(i + 1) % bins.length]) / 2
  );
  const middle = (area.indexOf(Math.max(...area)) + 0.5) * BIN;
  const offsets = hues.map((h) => ((h - middle + 540) % 360) - 180).filter((d) => Math.abs(d) < BIN * 1.5);
  return (middle + offsets.reduce((sum, d) => sum + d, 0) / offsets.length + 360) % 360;
}
