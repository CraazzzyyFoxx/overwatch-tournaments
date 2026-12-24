import { useLayoutEffect, useRef, type CSSProperties } from "react";

import { useCastRender } from "./render-context";

const ALIGN = { left: "flex-start", center: "center", right: "flex-end" } as const;
const MIN_SIZE = 8;

/**
 * A text in the middle of its box, as large as `size` allows and no larger than
 * the box does. It fills its parent, so the parent's size is the box.
 */
export function FitText({
  text,
  size,
  style,
  align = "left",
  wrap = false,
  cut = false,
  floor = 0
}: Readonly<{
  text: string;
  size: number;
  /** Everything but the font size; see `textStyle`. */
  style: CSSProperties;
  align?: "left" | "center" | "right";
  wrap?: boolean;
  /** Too long: end in an ellipsis instead of shrinking. */
  cut?: boolean;
  /** The smallest share of `size` one line may shrink to; past it the text ends in an ellipsis. */
  floor?: number;
}>) {
  // Read for its changes: a font that arrived makes every text measure itself again.
  useCastRender();
  const box = useRef<HTMLDivElement>(null);
  const line = useRef<HTMLSpanElement>(null);

  // No dependencies: the box is the parent, and a parent that changed size has rendered this too.
  useLayoutEffect(() => {
    const [outer, inner] = [box.current!, line.current!];
    const set = (value: number) => (inner.style.fontSize = `${value}px`);
    set(size);
    if (cut) return;
    const [width, height] = [outer.clientWidth, outer.clientHeight];
    if (!wrap) {
      inner.style.maxWidth = "";
      const share = Math.min(1, width / inner.offsetWidth, height / size);
      set(Math.max(MIN_SIZE, size * Math.max(floor, share)));
      if (share < floor) inner.style.maxWidth = "100%";
      return;
    }
    const fits = () => inner.scrollWidth <= width && inner.offsetHeight <= height;
    let [low, high] = [MIN_SIZE, size];
    if (fits()) return;
    while (high - low > 0.5) {
      const middle = (low + high) / 2;
      set(middle);
      if (fits()) low = middle;
      else high = middle;
    }
    set(low);
  });

  return (
    <div
      ref={box}
      style={{
        width: "100%",
        height: "100%",
        minWidth: 0,
        display: "flex",
        alignItems: "center",
        justifyContent: ALIGN[align]
      }}
    >
      <span
        ref={line}
        style={{
          ...style,
          display: "block",
          flexShrink: 0,
          // What is cut at the end must not lose its descenders too.
          lineHeight: cut || floor > 0 ? 1.25 : wrap ? 1.05 : 1,
          whiteSpace: wrap ? "pre-line" : "pre",
          ...(wrap || cut ? { maxWidth: "100%" } : null),
          ...(cut || floor > 0 ? { overflow: "hidden", textOverflow: "ellipsis" } : null)
        }}
      >
        {text}
      </span>
    </div>
  );
}
