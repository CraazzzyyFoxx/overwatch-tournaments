/**
 * Text fitting for the share cards. Satori wraps and clips but cannot shrink, so a name's size is chosen before it
 * draws, from the average widths of Onest's heavy weights.
 */

/** Advance width in ems. */
function charWidth(char: string): number {
  if (char === " ") return 0.26;
  if (/[.,:;'!|()ilIjftr·-]/.test(char)) return 0.38;
  if (/[MWmw@ЖШЩЮФМЫжшщюфмы]/.test(char)) return 0.92;
  if (/\p{Lu}/u.test(char)) return 0.74;
  if (/\p{Extended_Pictographic}|\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}|\p{Script=Hangul}/u.test(char)) return 1;
  return 0.63;
}

export const textWidth = (text: string, size: number): number =>
  [...text].reduce((sum, char) => sum + charWidth(char), 0) * size;

/** The largest size up to `max` at which one line fits `width`; never under `min`, where the caller clips. */
export function fitLine(text: string, width: number, max: number, min = 20): number {
  return Math.round(Math.max(min, Math.min(max, width / Math.max(textWidth(text, 1), 0.01))));
}

/** The largest size at which `text`, wrapped at spaces, fits a `width` x `height` box. */
export function fitBlock(text: string, width: number, height: number, max: number, min = 28, lineHeight = 1.05): number {
  const words = text.split(/\s+/).filter(Boolean);
  for (let size = max; size > min; size -= 2) {
    let lines = 1;
    let used = 0;
    let fits = true;
    for (const word of words) {
      const w = textWidth(word, size);
      if (w > width) {
        fits = false;
        break;
      }
      const next = used === 0 ? w : used + textWidth(" ", size) + w;
      if (next > width) {
        lines += 1;
        used = w;
      } else {
        used = next;
      }
    }
    if (fits && lines * size * lineHeight <= height) return size;
  }
  return min;
}
