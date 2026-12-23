import { create } from "zustand";

/** The command palette's open state: the top bar, the phone's bottom bar and the shortcut all open the one palette. */
export const useSitePaletteOpen = create<{ open: boolean; setOpen: (open: boolean) => void }>(
  (set) => ({
    open: false,
    setOpen: (open) => set({ open })
  })
);
