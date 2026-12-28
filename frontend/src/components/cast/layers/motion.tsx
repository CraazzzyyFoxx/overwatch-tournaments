import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from "react";

import type { CastSide } from "@/types/cast.types";

import { useCastRender } from "./render-context";

export const FADE_IN = "owt-cast-fade-in";
export const FADE_OUT = "owt-cast-fade-out";
export const ROLL_IN = "owt-cast-roll-in";
export const ROLL_OUT = "owt-cast-roll-out";
export const DROP = "owt-cast-drop";
export const WIPE = "owt-cast-wipe";
/** From and to `--cast-side`, an offset like "-100%, 0". */
export const SLIDE_IN = "owt-cast-slide-in";
export const SLIDE_OUT = "owt-cast-slide-out";
/** Two equal halves: at the end the second one stands where the first began. */
export const TICKER = "owt-cast-ticker";

/** `CastSceneView` declares these. */
export const CAST_KEYFRAMES = [
  `@keyframes ${FADE_IN}{from{opacity:0}}`,
  `@keyframes ${FADE_OUT}{to{opacity:0}}`,
  `@keyframes ${ROLL_IN}{from{transform:translateY(100%)}}`,
  `@keyframes ${ROLL_OUT}{to{transform:translateY(-100%)}}`,
  `@keyframes ${DROP}{from{transform:translateY(-40%);opacity:0}}`,
  `@keyframes ${WIPE}{from{clip-path:inset(0 100% 0 0)}to{clip-path:inset(0 0 0 0)}}`,
  `@keyframes ${SLIDE_IN}{from{transform:translate(var(--cast-side))}}`,
  `@keyframes ${SLIDE_OUT}{to{transform:translate(var(--cast-side))}}`,
  `@keyframes ${TICKER}{to{transform:translateX(-50%)}}`
].join("\n");

/** The `animation` of one move. */
export const move = (keyframes: string, ms: number, delay = 0) =>
  `${keyframes} ${ms}ms cubic-bezier(0.2, 0.8, 0.2, 1) ${delay}ms both`;

/** Everything of one change comes within this time: the reads of a new match, or what a hidden page had put off. */
const SETTLE_MS = 1000;

/**
 * Whether a change on the screen is news. It is not right after the page was
 * opened or shown again, nor after another match or another style came: what
 * changes then has been so for a while, and is simply there.
 */
export function useSettled(style: object, match: string): boolean {
  const picture = useMemo(() => ({ style, match }), [style, match]);
  const [seen, setSeen] = useState<object | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const wait = () => {
      if (!document.hidden) timer = setTimeout(() => setSeen(picture), SETTLE_MS);
    };
    const onVisibility = () => {
      clearTimeout(timer);
      setSeen(null);
      wait();
    };
    wait();
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [picture]);
  return seen === picture;
}

/**
 * What a value was before it changed, for as long as the change is `moving`:
 * draw both, animate them, and call `end` when the new one has arrived. A change
 * that must not move is over at once. `id` tells values apart that are not the
 * same object.
 */
export function useChange<T>(value: T, id: unknown = value): { was: T; moving: boolean; end: () => void } {
  const { motion } = useCastRender();
  const [known, setKnown] = useState({ value, id, was: value, moving: false });
  if (known.id !== id) setKnown({ value, id, was: known.value, moving: motion });
  else if (known.value !== value || (known.moving && !motion)) {
    setKnown({ ...known, value, moving: known.moving && motion });
  }
  return { was: known.was, moving: known.moving, end: () => setKnown((now) => ({ ...now, moving: false })) };
}

/** Whether this component has just come into a picture that was already there, and so moves in. */
export function useEntrance(): boolean {
  const { motion } = useCastRender();
  const [entering, setEntering] = useState(motion);
  if (entering && !motion) setEntering(false);
  return entering;
}

const COVER: CSSProperties = { position: "absolute", inset: 0 };

/** The look of a map under its texts. A win fills it from left to right over the look it had. */
export function WinFill({
  winner,
  look
}: Readonly<{ winner: CastSide | null; look: (winner: CastSide | null) => ReactNode }>) {
  const { was, moving, end } = useChange(winner);
  const fills = moving && winner !== null;
  return (
    <>
      {fills ? (
        <div key={`${was}`} style={COVER}>
          {look(was)}
        </div>
      ) : null}
      <div
        key={`${winner}`}
        style={{ ...COVER, animation: fills ? move(WIPE, 600) : undefined }}
        onAnimationEnd={(event) => event.target === event.currentTarget && end()}
      >
        {look(winner)}
      </div>
    </>
  );
}
