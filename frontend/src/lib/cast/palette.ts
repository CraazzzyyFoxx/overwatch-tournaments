import type { CastColor, CastColors, CastSide, CastThemeKey } from "@/types/cast.types";

/**
 * The shades a scene paints with, made from one colour: text (`main`, `body`,
 * `soft`), fills (`fill`, `dark`), the near-black `plate` behind them and the
 * `ink` that reads on `fill`. Only the hue of the colour survives, so any hero
 * reads on its own plate.
 */
export interface CastShades {
  main: string;
  body: string;
  soft: string;
  fill: string;
  dark: string;
  plate: string;
  ink: string;
}

export type CastPalette = Record<CastSide | "event" | "focus", CastShades>;

/** What the match and the community bring in; `null` is "nobody knows". */
export interface CastColorHints {
  a: string | null;
  b: string | null;
  event: string | null;
}

const FALLBACK: Record<CastSide | "event", string> = { a: "#2f8ff0", b: "#f0452f", event: "#1fd1b8" };
/** Tried in order for a side whose own colour is too close to the other one's. */
const SPARE = [FALLBACK.b, FALLBACK.a, "#37c871", "#b45cf0"];
/** Degrees of hue under which two sides read as the same team on a stream. */
const CLASH_HUE = 45;
/** Below this saturation a colour is a grey and its hue means nothing. */
const GREY = 0.12;

interface Hue {
  h: number;
  /** 0..1; greys stay grey instead of turning into whatever hue rounding left them. */
  s: number;
}

function hexToHue(hex: string): Hue {
  const [r, g, b] = [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255);
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const delta = max - min;
  if (delta === 0) return { h: 0, s: 0 };
  const light = (max + min) / 2;
  const sector =
    max === r ? ((g - b) / delta + 6) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
  return { h: sector * 60, s: delta / (1 - Math.abs(2 * light - 1)) };
}

/** `h` in degrees, `s` and `l` in percent. */
function hsl(h: number, s: number, l: number): string {
  const amplitude = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const value = l / 100 - amplitude * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return Math.round(255 * value)
      .toString(16)
      .padStart(2, "0");
  };
  return `#${channel(0)}${channel(8)}${channel(4)}`;
}

/** WCAG relative luminance of `#rrggbb`. */
export function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** The darkest tone of a hue that is at least `target` bright: blue and yellow need very different lightness. */
function bright(h: number, s: number, target: number): string {
  let light = 45;
  while (light < 90 && luminance(hsl(h, s, light)) < target) light += 1;
  return hsl(h, s, light);
}

export function castShades(hex: string): CastShades {
  const { h, s } = hexToHue(hex);
  const strength = s < GREY ? s : 1;
  const fill = hsl(h, 78 * strength, 50);
  return {
    main: bright(h, 86 * strength, 0.44),
    body: bright(h, 62 * strength, 0.5),
    soft: bright(h, 42 * strength, 0.32),
    fill,
    dark: hsl(h, 70 * strength, 24),
    plate: hsl(h, 58 * strength, 10),
    ink: inkOn(fill, fill)
  };
}

/** Whether two colours would paint both sides alike. */
export function castColorsClash(one: string, two: string): boolean {
  const [left, right] = [hexToHue(one), hexToHue(two)];
  const greys = Number(left.s < GREY) + Number(right.s < GREY);
  if (greys > 0) return greys === 2;
  const distance = Math.abs(left.h - right.h);
  return Math.min(distance, 360 - distance) < CLASH_HUE;
}

const apart = (other: string) => SPARE.find((spare) => !castColorsClash(spare, other))!;

const HEX = /^#[0-9a-f]{6}$/i;
/** Catalog and brand colours come from outside; anything but `#rrggbb` is unknown. */
const known = (hex: string | null) => (hex !== null && HEX.test(hex) ? hex : null);

/**
 * The document's colours where it names them, else the match's. A side the
 * document left on auto steps aside when both would look the same (`b` first);
 * two colours the organizer picked are left as they are.
 *
 * `focus` is whom the scene is about: a side, somebody else's own `#rrggbb`
 * (a team of the draft), or nobody, and then it is the event.
 *
 * The poster is a print in two colours: one side wears the event's, the other
 * is black and white, whatever heroes the captains play.
 */
export function castPalette(
  colors: CastColors,
  hints: CastColorHints,
  focus: CastSide | (string & {}) | null = null,
  theme: CastThemeKey | null = null
): CastPalette {
  const event = colors.event ?? known(hints.event) ?? FALLBACK.event;
  const print = theme === "poster";
  let a = colors.a ?? (print ? event : known(hints.a)) ?? FALLBACK.a;
  let b = colors.b ?? (print ? "#ffffff" : known(hints.b)) ?? FALLBACK.b;
  if (castColorsClash(a, b)) {
    if (colors.b === null) b = apart(a);
    else if (colors.a === null) a = apart(b);
  }
  const shades = { a: castShades(a), b: castShades(b), event: castShades(event) };
  if (focus === "a") return { ...shades, focus: shades.a };
  if (focus === "b") return { ...shades, focus: shades.b };
  const other = print ? null : known(focus);
  return { ...shades, focus: other === null ? shades.event : castShades(other) };
}

const DARK_INK = "#0d0d13";
const LIGHT_INK = "#ffffff";

/** How much a fill (`resolveCastColor`'s answer) covers, 0..1. */
export function castAlpha(fill: string): number {
  if (fill === "transparent") return 0;
  return fill.length === 9 ? parseInt(fill.slice(7), 16) / 255 : 1;
}

/**
 * Dark or white, whichever reads better on a fill (`resolveCastColor`'s
 * answer). A see-through fill is judged over the opaque colour under it.
 */
export function inkOn(fill: string, under: string): string {
  const [top, bottom] = [fill, under].map((color) => (color === "transparent" ? "#00000000" : color));
  const alpha = castAlpha(fill);
  const blended = [1, 3, 5].map((at) =>
    Math.round(parseInt(top.slice(at, at + 2), 16) * alpha + parseInt(bottom.slice(at, at + 2), 16) * (1 - alpha))
      .toString(16)
      .padStart(2, "0")
  );
  const light = luminance(`#${blended.join("")}`);
  return 1.05 / (light + 0.05) >= (light + 0.05) / (luminance(DARK_INK) + 0.05) ? LIGHT_INK : DARK_INK;
}

/** A document colour as CSS. */
export function resolveCastColor(color: CastColor, palette: CastPalette): string {
  if (color.startsWith("#") || color === "transparent") return color;
  const [owner, shade = "main"] = color.split("-");
  return palette[owner as keyof CastPalette][shade as keyof CastShades];
}
