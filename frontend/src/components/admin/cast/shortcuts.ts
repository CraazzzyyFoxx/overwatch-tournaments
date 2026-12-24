export type Shortcut =
  | { type: "undo" }
  | { type: "redo" }
  | { type: "duplicate" }
  | { type: "delete" }
  | { type: "deselect" }
  | { type: "nudge"; dx: number; dy: number };

const ARROWS: Record<string, readonly [number, number]> = {
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
  ArrowUp: [0, -1],
  ArrowDown: [0, 1]
};

/** Anything that reads keys itself: a field, an open list, a menu, a dialog. */
const TAKES_KEYS =
  "input, textarea, select, [contenteditable=true], [role=combobox], [role=listbox], [role=menu], [role=dialog], [role=alertdialog]";

/**
 * What a key means in the editor, `null` when it belongs to whatever has the
 * focus. Letters go by their place on the keyboard: on a Russian layout Ctrl+Z
 * arrives as "я".
 */
export function shortcutOf(event: KeyboardEvent): Shortcut | null {
  const target = event.target instanceof Element ? event.target : null;
  if (event.defaultPrevented || target?.closest(TAKES_KEYS)) return null;

  if (event.ctrlKey || event.metaKey) {
    if (event.code === "KeyZ") return { type: event.shiftKey ? "redo" : "undo" };
    if (event.code === "KeyD" && !event.shiftKey) return { type: "duplicate" };
    return null;
  }
  if (event.key === "Escape") return { type: "deselect" };
  if (event.key === "Delete" || event.key === "Backspace") return { type: "delete" };

  const arrow = ARROWS[event.key];
  // Elsewhere arrows move through tabs and scroll; a grip that has the focus moves its row.
  const free = !target || target === document.body || target.closest("[data-cast-keys]");
  if (!arrow || !free || target?.closest("[aria-roledescription=sortable]")) return null;
  const step = event.shiftKey ? 10 : 1;
  return { type: "nudge", dx: arrow[0] * step, dy: arrow[1] * step };
}
