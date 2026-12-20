import { getImageProps } from "next/image";

import type { RecapCard, RecapRole } from "@/types/recap.types";

import { formatAsOf, recapCardFileName } from "./RecapCardModel";

/** Postcard size in pixels: the preview, the PNG and the public page all draw this exact canvas. */
export const CARD_WIDTH = 1080;
export const CARD_HEIGHT = 1350;

const MARGIN = 72;
const INNER = CARD_WIDTH - MARGIN * 2;

// Canvas 2D cannot read CSS variables, so the recap palette (dark winter navy, mint, warm yellow, snow) is literal here.
const INK = {
  top: "#0c4658",
  mid: "#0a2037",
  base: "#071427",
  mint: "#70f9d1",
  warm: "#ffcf77",
  snow: "#fffaf0",
  soft: "#c8dce9",
  muted: "#9fb7c8",
  panel: "rgba(255,255,255,0.08)"
} as const;

const RARITY_INK: Record<string, string> = {
  Мифическая: "#ff7ad9",
  Легендарная: "#ffcf77",
  Эпическая: "#b99bff",
  Редкая: "#6fc3ff"
};
const RARITY_FALLBACK = "#a9bccb";

const ROLE_LABEL: Record<RecapRole, string> = {
  tank: "Танк",
  damage: "Урон",
  support: "Поддержка",
  flex: "Универсал",
  none: "Без боевых логов"
};

// The postcard shows the first three of these that are not zero.
const STAT_TILES = [
  ["tournaments", "Турниров"],
  ["podiums", "Подиумов"],
  ["series", "Серий"],
  ["mixes", "Миксов"],
  ["rounds", "Раундов"],
  ["maps", "Карт"]
] as const;

const MAX_AWARD_ROWS = 6;
const MAX_NOMINATIONS = 3;

/** Russian plural form for `n`: [1 день, 2 дня, 5 дней]. */
export function plural(n: number, [one, few, many]: readonly [string, string, string]): string {
  const abs = Math.abs(Math.trunc(n));
  const tail = abs % 100;
  if (tail >= 11 && tail <= 14) return many;
  const last = abs % 10;
  if (last === 1) return one;
  return last >= 2 && last <= 4 ? few : many;
}

/** `12 345`, with a no-break space. A malformed number is a zero, never `NaN` on a poster. */
export function formatCount(n: number): string {
  const safe = Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
  return String(safe).replace(/\B(?=(\d{3})+(?!\d))/g, "\u00a0");
}

type Measure = Pick<CanvasRenderingContext2D, "measureText">;

/** Fit `value` into `maxWidth`, cutting by whole characters (emoji stay whole) and ending with an ellipsis. */
export function clipText(ctx: Measure, value: string, maxWidth: number): string {
  const chars = Array.from(value.replace(/\s+/g, " ").trim());
  if (ctx.measureText(chars.join("")).width <= maxWidth) return chars.join("");
  while (chars.length > 1 && ctx.measureText(`${chars.join("")}…`).width > maxWidth) chars.pop();
  return `${chars.join("").trimEnd()}…`;
}

/** Word-wrap into at most `maxLines` lines; a word wider than the line is split, the last line gets the ellipsis. */
export function wrapText(
  ctx: Measure,
  value: string,
  maxWidth: number,
  maxLines: number
): string[] {
  const lines: string[] = [];
  let current = "";
  for (const word of value.split(/\s+/).filter(Boolean)) {
    let rest = word;
    while (ctx.measureText(rest).width > maxWidth) {
      const chars = Array.from(rest);
      let cut = chars.length;
      while (cut > 1 && ctx.measureText(chars.slice(0, cut).join("")).width > maxWidth) cut -= 1;
      if (current) lines.push(current);
      current = "";
      lines.push(chars.slice(0, cut).join(""));
      rest = chars.slice(cut).join("");
    }
    const joined = current ? `${current} ${rest}` : rest;
    if (ctx.measureText(joined).width <= maxWidth) {
      current = joined;
    } else {
      lines.push(current);
      current = rest;
    }
  }
  if (current) lines.push(current);
  if (lines.length <= maxLines) return lines;
  const kept = lines.slice(0, maxLines);
  kept[maxLines - 1] = clipText(ctx, `${kept[maxLines - 1]}…`, maxWidth);
  return kept;
}

// ─── Images ───────────────────────────────────────────────────────────────────

/**
 * An image URL the canvas may load, or `null`. Only http(s) with no embedded credentials, or a same-origin path:
 * `data:`, `blob:`, `javascript:` and protocol-relative URLs never reach an `Image`.
 */
export function safeImageUrl(src: string | null | undefined, base?: string): string | null {
  if (typeof src !== "string") return null;
  const value = src.trim();
  if (!value || value.length > 2048) return null;
  if (value.startsWith("/") && !value.startsWith("//")) return value;
  try {
    const url = new URL(value, base);
    const plain = url.protocol === "http:" || url.protocol === "https:";
    return plain && !url.username && !url.password ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * Where the canvas may fetch `src` from, best first. Art that lives on this site (a path, or this origin) is loaded
 * as is. Art from another origin usually sends no CORS headers, and the canvas would refuse to export with it, so it
 * goes through the site's own image optimizer first: `/_next/image` is same-origin and the optimizer only serves the
 * hosts in `NEXT_PUBLIC_IMAGE_REMOTE_PATTERNS`, so this is no open proxy. The URL itself comes last, for a host that
 * does send CORS headers. `width` is the pixel width the optimizer should resize to (one of the configured sizes).
 */
function imageCandidates(src: string | null | undefined, width: number): string[] {
  const base = typeof location === "undefined" ? undefined : location.href;
  const url = safeImageUrl(src, base);
  if (!url) return [];
  if (!base || url.startsWith("/") || new URL(url).origin === new URL(base).origin) return [url];
  try {
    // Fixed width, so the largest srcSet entry (the 2x) is the size asked for.
    const { props } = getImageProps({ src: url, alt: "", width, height: width, quality: 75 });
    return [props.src, url];
  } catch {
    // `next dev` throws for a host the optimizer does not serve.
    return [url];
  }
}

/**
 * Load the first of `src`'s candidates that works for the canvas. `crossOrigin="anonymous"` sends no cookies and
 * makes the browser require CORS approval; an image that does not get it fails to load instead of tainting the
 * canvas, so a PNG can always be exported. A failure resolves `null`: a missing hero costs the portrait, never the
 * card.
 */
export async function loadCardImage(
  src: string | null | undefined,
  signal: AbortSignal,
  width = 600
): Promise<HTMLImageElement | null> {
  for (const url of imageCandidates(src, width)) {
    if (signal.aborted) return null;
    const image = await loadImageFrom(url, signal);
    if (image) return image;
  }
  return null;
}

function loadImageFrom(url: string, signal: AbortSignal): Promise<HTMLImageElement | null> {
  if (signal.aborted) return Promise.resolve(null);
  const { promise, resolve } = Promise.withResolvers<HTMLImageElement | null>();
  const image = new Image();
  const settle = (value: HTMLImageElement | null) => {
    signal.removeEventListener("abort", onAbort);
    image.onload = null;
    image.onerror = null;
    resolve(value);
  };
  const onAbort = () => {
    image.src = "";
    settle(null);
  };
  signal.addEventListener("abort", onAbort, { once: true });
  image.onload = () => settle(image.naturalWidth > 0 && image.naturalHeight > 0 ? image : null);
  image.onerror = () => settle(null);
  image.crossOrigin = "anonymous";
  image.referrerPolicy = "no-referrer";
  image.decoding = "async";
  image.src = url;
  return promise;
}

// ─── Drawing ──────────────────────────────────────────────────────────────────

interface Paint {
  ctx: CanvasRenderingContext2D;
  font: (weight: number, size: number) => string;
  brand: string;
}

/** A readable font fit: the largest size from `max` down to `min` at which `value` fits `maxWidth`. */
function fitSize(
  p: Paint,
  value: string,
  weight: number,
  max: number,
  min: number,
  maxWidth: number
): number {
  let size = max;
  for (; size > min; size -= 4) {
    p.ctx.font = p.font(weight, size);
    if (p.ctx.measureText(value).width <= maxWidth) return size;
  }
  return min;
}

function roundRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number
) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}

function drawCover(
  ctx: CanvasRenderingContext2D,
  image: HTMLImageElement,
  x: number,
  y: number,
  w: number,
  h: number
) {
  const k = Math.max(w / image.naturalWidth, h / image.naturalHeight);
  ctx.drawImage(
    image,
    x + (w - image.naturalWidth * k) / 2,
    y + (h - image.naturalHeight * k) / 2,
    image.naturalWidth * k,
    image.naturalHeight * k
  );
}

function initial(name: string): string {
  return (Array.from(name.trim())[0] ?? "?").toUpperCase();
}

/** A round portrait: the image when there is one, otherwise the name's first letter. */
function drawPortrait(
  p: Paint,
  cx: number,
  cy: number,
  r: number,
  name: string,
  image: HTMLImageElement | null
) {
  const { ctx } = p;
  ctx.save();
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.clip();
  ctx.fillStyle = "#20405b";
  ctx.fillRect(cx - r, cy - r, r * 2, r * 2);
  if (image) {
    drawCover(ctx, image, cx - r, cy - r, r * 2, r * 2);
  } else {
    ctx.fillStyle = "#fff4af";
    ctx.font = p.font(850, Math.round(r));
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(initial(name), cx, cy + r * 0.04);
  }
  ctx.restore();
  ctx.strokeStyle = INK.mint;
  ctx.lineWidth = 6;
  ctx.beginPath();
  ctx.arc(cx, cy, r, 0, Math.PI * 2);
  ctx.stroke();
}

function drawFrame(p: Paint, card: RecapCard, map: HTMLImageElement | null) {
  const { ctx } = p;
  const sky = ctx.createLinearGradient(0, 0, 0, CARD_HEIGHT);
  sky.addColorStop(0, INK.top);
  sky.addColorStop(0.55, INK.mid);
  sky.addColorStop(1, INK.base);
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT);

  // The map the player spent the most time on, half-faded into the sky.
  const mapHeight = 820;
  if (map) {
    ctx.save();
    ctx.globalAlpha = 0.5;
    ctx.beginPath();
    ctx.rect(0, 0, CARD_WIDTH, mapHeight);
    ctx.clip();
    drawCover(ctx, map, 0, 0, CARD_WIDTH, mapHeight);
    ctx.restore();
  }
  const shade = ctx.createLinearGradient(0, 0, 0, mapHeight);
  shade.addColorStop(0, "rgba(7,20,39,0)");
  shade.addColorStop(1, "rgba(7,20,39,0.45)");
  ctx.fillStyle = shade;
  ctx.fillRect(0, 0, CARD_WIDTH, mapHeight);
  // Lay the sky back over the picture in thin bands of rising opacity. The sky gradient is absolute, so the
  // last band is exactly the colour below it and the picture's bottom edge never shows as a line.
  const from = 440;
  const bands = 95;
  const band = (mapHeight - from) / bands;
  ctx.fillStyle = sky;
  for (let i = 0; i < bands; i += 1) {
    ctx.globalAlpha = ((i + 1) / bands) ** 1.6;
    ctx.fillRect(0, from + i * band, CARD_WIDTH, band);
  }
  ctx.globalAlpha = 1;

  // Snow: a fixed seed, so the preview, the PNG and a re-download are the same picture.
  let seed = 7;
  const next = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  ctx.fillStyle = INK.snow;
  for (let i = 0; i < 70; i += 1) {
    ctx.globalAlpha = 0.15 + next() * 0.4;
    ctx.beginPath();
    ctx.arc(next() * CARD_WIDTH, next() * CARD_HEIGHT, 1.5 + next() * 3, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.globalAlpha = 1;

  ctx.textBaseline = "alphabetic";
  ctx.textAlign = "left";
  ctx.fillStyle = INK.mint;
  ctx.font = p.font(800, 30);
  ctx.fillText(`OVERWATCH · ${card.year}`, MARGIN, 100);
  ctx.textAlign = "right";
  ctx.fillStyle = INK.soft;
  ctx.font = p.font(600, 26);
  ctx.fillText(clipText(ctx, card.scope, 460), CARD_WIDTH - MARGIN, 100);

  ctx.fillStyle = INK.muted;
  ctx.font = p.font(560, 24);
  ctx.textAlign = "left";
  const asOf = formatAsOf(card.asOf);
  const dated = asOf ? `Данные на ${asOf}` : "";
  if (dated) ctx.fillText(dated, MARGIN, 1312);
  ctx.textAlign = "right";
  const room = INNER - (dated ? ctx.measureText(dated).width + 40 : 0);
  ctx.fillText(clipText(ctx, p.brand, room), CARD_WIDTH - MARGIN, 1312);
  ctx.textAlign = "left";
}

function drawPersonal(
  p: Paint,
  card: Extract<RecapCard, { kind: "personal" }>,
  hero: HTMLImageElement | null
) {
  const { ctx } = p;
  drawPortrait(p, 172, 260, 100, card.name, hero);

  const textX = 300;
  const textW = 700;
  const name = card.name.trim() || "Игрок";
  const size = fitSize(p, name, 880, 88, 40, textW);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.font = p.font(880, size);
  ctx.fillStyle = INK.snow;
  ctx.fillText(clipText(ctx, name, textW), textX, 262);
  ctx.font = p.font(650, 30);
  ctx.fillStyle = INK.mint;
  ctx.fillText(ROLE_LABEL[card.role], textX, 316);

  // Measure the title, its line and the nominations first, then centre the whole block between the
  // header (portrait ends at 360) and the tiles (start at 1120), so no gap collects on one side.
  ctx.font = p.font(850, 76);
  const titleLines = wrapText(ctx, card.title.trim() || "Итоги года", INNER, 2);
  ctx.font = p.font(520, 32);
  const detail = card.titleDetail?.trim();
  const detailLines = detail ? wrapText(ctx, detail, INNER, 3) : [];
  // Cards published before nominations existed have none.
  const nominations = (card.nominations ?? []).slice(0, MAX_NOMINATIONS);
  const titleHeight = 88 + (titleLines.length - 1) * 84;
  const detailHeight = detailLines.length ? 58 + (detailLines.length - 1) * 44 : 0;
  const listHeight = nominations.length ? 96 + 50 + (nominations.length - 1) * 60 : 0;
  const slack = Math.max(0, 1120 - 360 - 60 - (titleHeight + detailHeight + listHeight));
  let y = 360 + 30 + slack / 2;

  ctx.fillStyle = INK.warm;
  ctx.font = p.font(800, 26);
  ctx.fillText("ТИТУЛ ГОДА", MARGIN, y);
  ctx.fillStyle = INK.mint;
  ctx.font = p.font(850, 76);
  titleLines.forEach((line, index) => ctx.fillText(line, MARGIN, y + 88 + index * 84));
  y += titleHeight;
  if (detailLines.length) {
    ctx.fillStyle = INK.soft;
    ctx.font = p.font(520, 32);
    detailLines.forEach((line, index) => ctx.fillText(line, MARGIN, y + 58 + index * 44));
    y += detailHeight;
  }

  if (nominations.length) {
    const top = y + 96;
    ctx.fillStyle = INK.soft;
    ctx.font = p.font(800, 24);
    ctx.fillText("НОМИНАЦИИ", MARGIN, top);
    nominations.forEach((award, index) => {
      const ink = RARITY_INK[award.rarity] ?? RARITY_FALLBACK;
      const baseline = top + 50 + index * 60;
      ctx.fillStyle = ink;
      ctx.beginPath();
      ctx.arc(84, baseline - 11, 8, 0, Math.PI * 2);
      ctx.fill();
      ctx.font = p.font(700, 30);
      ctx.fillStyle = INK.snow;
      ctx.fillText(clipText(ctx, award.name, 640), 108, baseline);
      ctx.font = p.font(650, 24);
      ctx.fillStyle = ink;
      ctx.textAlign = "right";
      ctx.fillText(clipText(ctx, award.rarity || "Обычная", 230), CARD_WIDTH - MARGIN, baseline);
      ctx.textAlign = "left";
    });
  }

  STAT_TILES.map(([key, label]) => [card.stats[key] ?? 0, label] as const)
    .filter(([value]) => Number.isFinite(value) && value > 0)
    .slice(0, 3)
    .forEach(([value, label], index) => {
      const x = MARGIN + index * 320;
      ctx.fillStyle = INK.panel;
      roundRect(ctx, x, 1120, 296, 130, 22);
      ctx.fill();
      const text = formatCount(value);
      ctx.fillStyle = INK.mint;
      ctx.font = p.font(850, fitSize(p, text, 850, 62, 28, 296 - 48));
      ctx.fillText(text, x + 24, 1190);
      ctx.fillStyle = INK.soft;
      ctx.font = p.font(560, 24);
      ctx.fillText(clipText(ctx, label, 296 - 48), x + 24, 1230);
    });
}

function drawAwards(
  p: Paint,
  card: Extract<RecapCard, { kind: "awards" }>,
  hero: HTMLImageElement | null
) {
  const { ctx } = p;
  const name = card.name.trim() || "Игрок";
  drawPortrait(p, 172, 260, 100, card.name, hero);
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = INK.snow;
  ctx.font = p.font(880, fitSize(p, name, 880, 88, 40, 700));
  ctx.fillText(clipText(ctx, name, 700), 300, 262);
  ctx.fillStyle = INK.mint;
  ctx.font = p.font(850, 40);
  ctx.fillText("Награды года", 300, 316);
  const total = card.awards.length;
  ctx.fillStyle = INK.soft;
  ctx.font = p.font(560, 28);
  ctx.fillText(
    `${formatCount(total)} ${plural(total, ["награда", "награды", "наград"])}`,
    300,
    360
  );

  if (total === 0) {
    ctx.fillStyle = INK.muted;
    ctx.font = p.font(560, 32);
    ctx.fillText("В этом году наград не было.", MARGIN, 440);
    return;
  }

  card.awards.slice(0, MAX_AWARD_ROWS).forEach((award, index) => {
    const y = 394 + index * 128;
    const ink = RARITY_INK[award.rarity] ?? RARITY_FALLBACK;
    ctx.fillStyle = INK.panel;
    roundRect(ctx, MARGIN, y, INNER, 112, 20);
    ctx.fill();
    ctx.fillStyle = ink;
    roundRect(ctx, MARGIN, y, 10, 112, 5);
    ctx.fill();

    ctx.textAlign = "right";
    ctx.font = p.font(700, 26);
    ctx.fillStyle = ink;
    ctx.fillText(clipText(ctx, award.rarity || "Обычная", 230), CARD_WIDTH - MARGIN - 28, y + 48);
    ctx.font = p.font(560, 24);
    ctx.fillStyle = INK.muted;
    ctx.fillText(
      clipText(
        ctx,
        `${formatCount(award.recipients)} ${plural(award.recipients, ["получатель", "получателя", "получателей"])}`,
        230
      ),
      CARD_WIDTH - MARGIN - 28,
      y + 90
    );

    ctx.textAlign = "left";
    ctx.font = p.font(750, 36);
    ctx.fillStyle = INK.snow;
    ctx.fillText(clipText(ctx, award.name, 590), MARGIN + 36, y + 48);
    ctx.font = p.font(520, 26);
    ctx.fillStyle = INK.soft;
    ctx.fillText(clipText(ctx, award.detail, 590), MARGIN + 36, y + 90);
  });

  const hidden = total - MAX_AWARD_ROWS;
  if (hidden > 0) {
    ctx.fillStyle = INK.muted;
    ctx.font = p.font(600, 26);
    ctx.fillText(`и ещё ${formatCount(hidden)}`, MARGIN, 1262);
  }
}

function drawDuo(
  p: Paint,
  card: Extract<RecapCard, { kind: "duo" }>,
  hero: HTMLImageElement | null
) {
  const { ctx } = p;
  const { partner } = card;
  ctx.textAlign = "left";
  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = INK.warm;
  ctx.font = p.font(800, 26);
  ctx.fillText("ДУЭТ ГОДА", MARGIN, 232);
  ctx.font = p.font(880, 104);
  const lead = "Не в ";
  ctx.fillStyle = INK.snow;
  ctx.fillText(lead, MARGIN, 340);
  ctx.fillStyle = INK.mint;
  ctx.fillText("одиночку", MARGIN + ctx.measureText(lead).width, 340);

  const left = card.name.trim() || "Игрок";
  const right = partner.name.trim() || "Напарник";
  drawPortrait(p, 300, 580, 120, left, hero);
  drawPortrait(p, 780, 580, 120, right, null);
  ctx.strokeStyle = INK.mint;
  ctx.lineWidth = 6;
  ctx.lineCap = "round";
  ctx.beginPath();
  ctx.moveTo(440, 580);
  ctx.lineTo(640, 580);
  ctx.stroke();
  ctx.fillStyle = INK.mint;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.font = p.font(850, 72);
  ctx.fillText("+", 540, 574);

  ctx.textBaseline = "alphabetic";
  ctx.fillStyle = INK.snow;
  for (const [name, cx] of [
    [left, 300],
    [right, 780]
  ] as const) {
    ctx.font = p.font(800, fitSize(p, name, 800, 48, 28, 440));
    ctx.fillText(clipText(ctx, name, 440), cx, 780);
  }

  const together = Math.trunc(partner.count);
  const countText = formatCount(together);
  ctx.fillStyle = INK.mint;
  ctx.font = p.font(900, fitSize(p, countText, 900, 220, 100, INNER));
  ctx.fillText(countText, CARD_WIDTH / 2, 1030);
  ctx.fillStyle = INK.soft;
  ctx.font = p.font(600, 36);
  ctx.fillText(`${plural(together, ["раз", "раза", "раз"])} в одной команде`, CARD_WIDTH / 2, 1090);

  const winPct =
    partner.count > 0 ? Math.min(100, Math.round((partner.wins * 100) / partner.count)) : 0;
  ctx.fillStyle = INK.warm;
  ctx.font = p.font(750, 38);
  ctx.fillText(`Побед вместе: ${formatCount(partner.wins)} · ${winPct}%`, CARD_WIDTH / 2, 1190);
}

// ─── Public entry points ──────────────────────────────────────────────────────

/** What the drawing needs that arrives late: fonts and images. */
export interface CardAssets {
  family: string;
  hero: HTMLImageElement | null;
  map: HTMLImageElement | null;
}

/** Draw the whole card, synchronously, onto a 1080×1350 context. */
export function drawRecapCard(
  ctx: CanvasRenderingContext2D,
  card: RecapCard,
  assets: CardAssets,
  brand: string
) {
  const paint: Paint = {
    ctx,
    brand,
    font: (weight, size) => `${weight} ${size}px ${assets.family}`
  };
  ctx.save();
  drawFrame(paint, card, assets.map);
  if (card.kind === "personal") drawPersonal(paint, card, assets.hero);
  else if (card.kind === "awards") drawAwards(paint, card, assets.hero);
  else drawDuo(paint, card, assets.hero);
  ctx.restore();
}

/** The site's display face as a canvas font stack; next/font hashes the family name, so it is read back from CSS. */
function displayFamily(): string {
  const probe = document.createElement("span");
  probe.style.cssText = "position:absolute;visibility:hidden;font-family:var(--aqt-display)";
  document.body.appendChild(probe);
  const resolved = getComputedStyle(probe).fontFamily;
  probe.remove();
  return `${resolved ? `${resolved}, ` : ""}Onest, system-ui, -apple-system, "Segoe UI", sans-serif`;
}

async function loadAssets(card: RecapCard, signal: AbortSignal): Promise<CardAssets> {
  const family = displayFamily();
  const [hero, map] = await Promise.all([
    // Drawn 200px wide; the map is a 1080px banner. Widths are what the image optimizer resizes to.
    loadCardImage(card.hero?.image, signal, 128),
    loadCardImage(card.mapImage, signal, 600),
    // A face that is not on the page yet would be drawn in the fallback: ask for the weights the poster uses.
    Promise.all(
      [560, 800, 880].map((weight) => document.fonts.load(`${weight} 40px ${family}`, "Аa"))
    ).catch(() => undefined)
  ]);
  return { family, hero, map };
}

/**
 * Draw `card` onto `canvas`. Everything asynchronous (fonts, the hero image) is awaited first and the canvas is
 * touched only afterwards, so a card that was replaced meanwhile never half-paints: `false` means `signal` fired
 * and nothing was drawn.
 */
export async function paintRecapCard(
  canvas: HTMLCanvasElement,
  card: RecapCard,
  signal: AbortSignal,
  brand: string
): Promise<boolean> {
  const assets = await loadAssets(card, signal);
  if (signal.aborted) return false;
  const ctx = canvas.getContext("2d");
  if (!ctx) throw new Error("recap: canvas 2d context is unavailable");
  if (canvas.width !== CARD_WIDTH) canvas.width = CARD_WIDTH;
  if (canvas.height !== CARD_HEIGHT) canvas.height = CARD_HEIGHT;
  drawRecapCard(ctx, card, assets, brand);
  return true;
}

/** The card as a PNG, drawn on its own canvas, so exporting never depends on what the preview shows. */
export async function renderRecapCardPng(
  card: RecapCard,
  signal: AbortSignal,
  brand: string
): Promise<Blob | null> {
  const canvas = document.createElement("canvas");
  if (!(await paintRecapCard(canvas, card, signal, brand))) return null;
  const { promise, resolve, reject } = Promise.withResolvers<Blob>();
  canvas.toBlob(
    (blob) => (blob ? resolve(blob) : reject(new Error("recap: PNG encoding failed"))),
    "image/png"
  );
  return promise;
}

/** Hand `blob` to the browser as a file download of the card. */
export function saveRecapCardPng(card: Pick<RecapCard, "kind" | "year">, blob: Blob) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = recapCardFileName(card);
  document.body.appendChild(link);
  link.click();
  link.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
