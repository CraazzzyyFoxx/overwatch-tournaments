import type { CastAsset } from "@/types/cast.types";

/** Letters no Latin alphabet lends a look-alike to. */
const LETTERS = ["Ж", "Щ", "Ю", "Ы", "б", "я"];
/** A letter the font lacks is drawn by the fallback, and these two draw it at different widths. */
const FALLBACKS = ["serif", "monospace"] as const;

/** Whether a font draws Russian itself: then the fallback behind it changes nothing. */
export function drawsCyrillic(
  width: (letter: string, fallback: (typeof FALLBACKS)[number]) => number
): boolean {
  return LETTERS.every((letter) => {
    const [one, other] = FALLBACKS.map((fallback) => width(letter, fallback));
    return Math.abs(one - other) < 0.01;
  });
}

/** Loads the uploaded face and measures it. A font that does not load rejects. */
export async function fontHasCyrillic(asset: CastAsset): Promise<boolean> {
  const family = `cast-check-${asset.id}`;
  const face = new FontFace(family, `url("${asset.url}")`);
  document.fonts.add(await face.load());
  try {
    const context = document.createElement("canvas").getContext("2d")!;
    return drawsCyrillic((letter, fallback) => {
      context.font = `100px "${family}", ${fallback}`;
      return context.measureText(letter).width;
    });
  } finally {
    document.fonts.delete(face);
  }
}
