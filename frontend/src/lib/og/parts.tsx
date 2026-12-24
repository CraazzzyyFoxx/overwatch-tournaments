import type { CSSProperties, ReactNode } from "react";

import { panel } from "./art";
import { OG_SIZE } from "./size";
import type { Palette } from "./palette";

// Share card building blocks. Satori lays out only flex boxes, and every colour is a literal: it cannot resolve the
// theme's custom properties.

export const { width: W, height: H } = OG_SIZE;
/** Every diagonal of the family leans by the same amount: dx per dy. */
export const LEAN = 0.2;

interface BoxProps {
  children?: ReactNode;
  style?: CSSProperties;
}

export const Row = ({ children, style }: BoxProps) => <div style={{ display: "flex", ...style }}>{children}</div>;

export const Col = ({ children, style }: BoxProps) => (
  <div style={{ display: "flex", flexDirection: "column", ...style }}>{children}</div>
);

/** One run of text. `clip` keeps it inside that width, on one line or on as many as `lines` says. */
export function T({
  size,
  weight = 400,
  color,
  clip,
  lines = 1,
  tight = 0,
  lineHeight = 1.15,
  children
}: {
  size: number;
  weight?: 400 | 600 | 700 | 900;
  color: string;
  clip?: number;
  lines?: number;
  tight?: number;
  lineHeight?: number;
  children: ReactNode;
}) {
  return (
    <div
      style={{
        // Satori draws the ellipsis only on a block box.
        display: clip ? "block" : "flex",
        fontSize: size,
        fontWeight: weight,
        color,
        letterSpacing: tight,
        lineHeight,
        ...(clip ? { maxWidth: clip, overflow: "hidden", textOverflow: "ellipsis" } : {}),
        ...(clip && lines === 1 ? { whiteSpace: "nowrap" } : {}),
        ...(clip && lines > 1 ? { lineClamp: lines, wordBreak: "break-word" } : {})
      }}
    >
      {children}
    </div>
  );
}

// eslint-disable-next-line @next/next/no-img-element
const Img = (props: { src: string; w: number; h: number; style?: CSSProperties }) => <img src={props.src} alt="" width={props.w} height={props.h} style={props.style} />;
export { Img };

/** A box cut along the family's diagonal; `left` / `right` say which edges lean. */
function slant(x: number, w: number, h: number, edges: { left?: boolean; right?: boolean }): CSSProperties {
  const dx = h * LEAN;
  const l = edges.left ? dx : 0;
  const r = edges.right ? dx : 0;
  return {
    position: "absolute",
    left: x,
    top: 0,
    width: w,
    height: h,
    display: "flex",
    clipPath: `polygon(${l}px 0px, ${w}px 0px, ${w - r}px ${h}px, 0px ${h}px)`
  };
}

export function Slanted({ x, w, h = H, left, right, src }: { x: number; w: number; h?: number; left?: boolean; right?: boolean; src: string }) {
  return (
    <div style={slant(x, w, h, { left, right })}>
      <Img src={src} w={Math.ceil(w)} h={h} />
    </div>
  );
}

/** The line along a cut. */
export function Stripe({ x, w, color }: { x: number; w: number; color: string }) {
  const dx = H * LEAN;
  return (
    <div
      style={{
        position: "absolute",
        left: x,
        top: 0,
        width: w + dx,
        height: H,
        display: "flex",
        background: color,
        clipPath: `polygon(${dx}px 0px, ${dx + w}px 0px, ${w}px ${H}px, 0px ${H}px)`
      }}
    />
  );
}

/** The platform's mark (`public/brand-mark.svg`) in the card's own colour. */
export const Mark = ({ size, color }: { size: number; color: string }) => (
  <svg width={size} height={size} viewBox="8 12 48 38">
    <path d="M 14 44 L 14 30 L 32 30 L 32 18" fill="none" stroke={color} strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" opacity="0.6" />
    <path d="M 50 44 L 50 30 L 32 30" fill="none" stroke={color} strokeWidth="6" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

/** Where the poster's cut meets the bottom edge, and the art to the right of it. */
const CUT = 420;
export const POSTER_ART = { w: W - CUT, h: H };

/** How wide a line may be at height `y` before it runs into the poster's cut. */
export const posterWidth = (y: number): number => CUT - 14 - 56 - 18 + (H - y) * LEAN;

/** The plate with the words on the left, the art on the right, one diagonal between them. */
export async function Poster({ art, palette, header, children }: { art: string | null; palette: Palette; header: ReactNode; children: ReactNode }) {
  const picture = art ?? (await panel(POSTER_ART.w, H, { hue: palette.hue, plate: palette.plate }));
  return (
    <Row style={{ width: W, height: H, background: palette.plate, fontFamily: "Onest", position: "relative" }}>
      {picture ? <Slanted x={CUT} w={POSTER_ART.w} left src={picture} /> : null}
      <Stripe x={CUT - 14} w={14} color={palette.title} />
      <Col style={{ position: "absolute", left: 56, top: 48, width: 470, height: H - 96, justifyContent: "space-between" }}>
        {header}
        {children}
      </Col>
      <Row style={{ position: "absolute", right: 28, bottom: 26, background: palette.plate, borderRadius: 14, padding: "8px 10px" }}>
        <Mark size={36} color={palette.title} />
      </Row>
    </Row>
  );
}

/** Pictures side by side, cut by parallel diagonals, from `x0` to the right edge. */
export async function strips(x0: number, items: ((w: number) => Promise<string | null>)[]): Promise<ReactNode[]> {
  const dx = H * LEAN;
  const step = Math.floor((W - x0 - dx) / items.length) + Math.ceil(dx / items.length);
  return Promise.all(
    items.map(async (draw, i) => {
      const last = i === items.length - 1;
      const x = x0 + i * step;
      const w = last ? W - x : step + dx - 10;
      const src = await draw(Math.ceil(w));
      return src ? <Slanted key={i} x={x} w={w} left right={!last} src={src} /> : null;
    })
  );
}
