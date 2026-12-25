"use client";

import { useRef } from "react";

/**
 * Hands focus back to whatever opened a dialog that has no `DialogTrigger` of its own, its `open` set from elsewhere:
 * Radix returns focus only to a trigger, so without this a keyboard reader lands at the top of the page. Spread on the
 * dialog's or the sheet's content.
 */
export function useReturnFocus(): { onOpenAutoFocus: () => void; onCloseAutoFocus: () => void } {
  const opener = useRef<Element | null>(null);
  return {
    // Fires before focus moves in, so the opener still has it.
    onOpenAutoFocus: () => {
      opener.current = document.activeElement;
    },
    onCloseAutoFocus: () => {
      if (opener.current instanceof HTMLElement) opener.current.focus();
    }
  };
}
