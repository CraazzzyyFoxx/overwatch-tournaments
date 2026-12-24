import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { ReactElement } from "react";

import { ImageResponse } from "next/og";
import sharp from "sharp";

import { getFormatLocale } from "@/lib/datetime/server";

import { OG_CONTENT_TYPE, OG_SIZE } from "./size";

/**
 * Satori rasterizes outside the browser: it cannot read `woff2`, and the font
 * bundled with `next/og` carries no Cyrillic, so half of every roster would
 * come out as tofu. These are static instances of the same vendored Onest the
 * site itself loads (see `src/app/fonts/README.md`). `next.config.mjs` traces
 * them into the standalone output, where `process.cwd()` is the app root.
 */
const FONT_DIR = join(process.cwd(), "src", "app", "fonts");
const WEIGHTS = [400, 600, 700, 900] as const;

let fontsPromise: Promise<
  { name: string; data: Buffer; weight: (typeof WEIGHTS)[number]; style: "normal" }[]
> | null = null;

function loadOgFonts() {
  // Read once per process: the files never change under a running server.
  fontsPromise ??= Promise.all(
    WEIGHTS.map(async (weight) => ({
      name: "Onest",
      data: await readFile(join(FONT_DIR, `onest-${weight}.ttf`)),
      weight,
      style: "normal" as const
    }))
  );
  return fontsPromise;
}

/** Cards drawn at once, and how many may wait: a draw holds a decoded cover, and the container has 1 GB. */
const MAX_DRAWING = 2;
const MAX_WAITING = 20;
let drawing = 0;
const waiting: (() => void)[] = [];
const underway = new Map<string, Promise<Response>>();

async function inTurn(draw: () => Promise<Response>): Promise<Response> {
  if (drawing >= MAX_DRAWING) {
    if (waiting.length >= MAX_WAITING) return new Response(null, { status: 503, headers: { "retry-after": "5" } });
    // The one who leaves hands its place over, so `drawing` does not move.
    const { promise, resolve } = Promise.withResolvers<void>();
    waiting.push(resolve);
    await promise;
  } else {
    drawing += 1;
  }
  try {
    return await draw();
  } finally {
    const next = waiting.shift();
    if (next) next();
    else drawing -= 1;
  }
}

/**
 * What every card route answers with. The addresses are public and a message is opened by many at once, so the same
 * card asked for while it is being drawn is drawn once, and different ones take turns.
 */
export async function serveCard(name: string, draw: () => Promise<Response>): Promise<Response> {
  // The language of the words and the shape of the dates: all that a card takes from the one who asks.
  const key = `${name}:${await getFormatLocale()}`;
  let card = underway.get(key);
  if (!card) {
    card = inTurn(draw).finally(() => underway.delete(key));
    underway.set(key, card);
  }
  return (await card).clone();
}

/**
 * One finished card. JPEG, because a card is mostly a photograph: the PNG Satori
 * writes is six times heavier, and Discord loads the picture with the message.
 */
export async function shareCard(card: ReactElement): Promise<Response> {
  const png = await new ImageResponse(card, { ...OG_SIZE, fonts: await loadOgFonts() }).arrayBuffer();
  const body = await sharp(Buffer.from(png)).jpeg({ quality: 86, mozjpeg: true }).toBuffer();
  return new Response(new Uint8Array(body), {
    // `ImageResponse`'s own policy: a score or a roster changes under the same address.
    headers: { "content-type": OG_CONTENT_TYPE, "cache-control": "public, max-age=0, must-revalidate" }
  });
}
