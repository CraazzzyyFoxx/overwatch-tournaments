"use client";

import { useCallback, useRef, type MouseEvent } from "react";

/** As far apart as the two presses of a double one may be. */
const DOUBLE_PRESS_MS = 500;
const DOUBLE_PRESS_PX = 8;

/**
 * A second quick press opens the editor of the player the FIRST one was on. That first press opens the player's card,
 * which moves the rows under a resting pointer: the row the second press lands on may be anybody's. For the same reason
 * the browser's own count (`event.detail`) will not do: it may start again on a new element.
 */
export function useDoublePress(onDoublePress: (playerId: number) => void) {
  const pressed = useRef<number | null>(null);
  const last = useRef({ at: 0, x: 0, y: 0 });

  return {
    /** Tell it whose card a press opened. Stable: the rows it reaches are memoized. */
    notePress: useCallback((playerId: number | null) => {
      pressed.current = playerId;
    }, []),
    /** For the element around every row. */
    onClickCapture: (event: MouseEvent<HTMLElement>) => {
      const { timeStamp: at, clientX: x, clientY: y } = event;
      const first = { ...last.current, playerId: pressed.current };
      last.current = { at, x, y };
      pressed.current = null;
      // A press of Enter is a click with no count and no place.
      if (event.detail === 0 || first.playerId === null) return;
      if (at - first.at > DOUBLE_PRESS_MS || Math.hypot(x - first.x, y - first.y) > DOUBLE_PRESS_PX) return;
      event.stopPropagation();
      onDoublePress(first.playerId);
    }
  };
}
