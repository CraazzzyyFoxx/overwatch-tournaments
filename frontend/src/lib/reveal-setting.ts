/** Where one settings row is. */
export interface SettingAnchor {
  /** `SettingGroup` id of its card. */
  group: string;
  /** Its `SettingRow` `anchor` or `htmlFor`; a row drawn once per game adds `-<game>`. Without it: the card itself. */
  row?: string;
  /** The page the card is on, query included, when the reader is being taken there: two pages may name a card the same. */
  path?: string;
}

const TICK_MS = 100;
/** A lazy page, its data and an account dialog loaded on first use all fit in this. */
const GIVE_UP_TICKS = 100;
/** How long a card may stand without its row before the row is taken for absent. */
const ROW_WAIT_TICKS = 20;
const OUTLINE_MS = 4000;

let stop = () => {};

const BUSY = '[aria-busy="true"]';
/** The "discard changes?" prompt between the pick and the page. */
const PROMPT = '[role="alertdialog"]';

/**
 * On screen for the reader: not in the inert ghost of the next page, nor behind a dialog that is still closing, nor
 * the skeleton of a section whose rows are still loading.
 */
const reachable = (selector: string) =>
  [...document.querySelectorAll<HTMLElement>(selector)].find(
    (element) =>
      !element.closest(`[inert], [aria-hidden="true"], ${BUSY}`) &&
      // Safari before 17.4 has no `checkVisibility`.
      element.checkVisibility?.() !== false
  );

function land(target: HTMLElement) {
  target.scrollIntoView({ block: "nearest" });
  const control = target.dataset.setting
    ? target.querySelector<HTMLElement>(":is(input, textarea, button):not([hidden]):not(:disabled)")
    : null;
  if (!control) target.tabIndex = -1;
  (control ?? target).focus({ preventScroll: true });

  target.dataset.settingFound = "";
  const timer = window.setTimeout(() => stop(), OUTLINE_MS);
  stop = () => {
    window.clearTimeout(timer);
    delete target.dataset.settingFound;
  };
}

/**
 * Scrolls to one settings row, focuses its control and outlines it for a few seconds.
 *
 * The page or dialog that holds the row may still be on its way, so this waits for it, and drops the search as soon
 * as the reader does anything else. A row this game or tournament does not have gives way to its card. While a prompt
 * about unsaved edits is open the wait stands still: its answer decides whether the page comes.
 */
export function revealSetting({ group, row, path }: SettingAnchor): void {
  stop();
  const reader = new AbortController();
  let ticks = 0;
  let cardTicks = 0;
  let last: HTMLElement | undefined;

  const search = () => {
    if (document.querySelector(PROMPT)) return;
    ticks += 1;
    if (ticks > GIVE_UP_TICKS) return stop();
    // Not from the start: the Enter that picked the search result is still on its way up.
    if (ticks === 1) {
      for (const type of ["pointerdown", "keydown"]) {
        window.addEventListener(type, stop, { signal: reader.signal });
      }
    }
    if (path && window.location.pathname + window.location.search !== path) return;

    let card = reachable(`#${group}`);
    if (card?.querySelector(BUSY)) card = undefined;
    if (card) cardTicks += 1;
    const found =
      (row && (reachable(`[data-setting="${row}"]`) ?? reachable(`[data-setting^="${row}-"]`))) ||
      (!row || cardTicks > ROW_WAIT_TICKS ? card : undefined);
    // Twice in a row: an opening dialog takes the focus for itself a moment after its content appears.
    if (found && found === last) {
      stop();
      return land(found);
    }
    last = found;
  };

  const timer = window.setInterval(search, TICK_MS);
  stop = () => {
    window.clearInterval(timer);
    reader.abort();
  };
}
