const ASKED_KEY = "owt-favorites-dm-asked";

/** Whether this browser was already offered Discord messages about favourite players. */
export function wasFavoritesPromptShown(): boolean {
  try {
    return window.localStorage.getItem(ASKED_KEY) !== null;
  } catch {
    // Storage blocked: the answer could not be kept, so do not ask on every star.
    return true;
  }
}

export function rememberFavoritesPrompt(): void {
  try {
    window.localStorage.setItem(ASKED_KEY, "1");
  } catch {
    // Storage blocked: `wasFavoritesPromptShown` already answers yes.
  }
}
