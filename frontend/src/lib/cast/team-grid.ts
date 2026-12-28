export interface TeamGrid {
  columns: number;
  rows: number;
  /** Against the size a card was drawn for. */
  scale: number;
  perPage: number;
}

/** A few teams alone on a page do not grow past this. */
const MOST = 1.2;

/**
 * The largest cards that show all `count` teams in a box at once. Where they
 * would be smaller than `least`, the teams are dealt out over as many pages as
 * it takes, evenly: no last page with one of them.
 */
export function teamGrid(
  count: number,
  box: Readonly<{ w: number; h: number }>,
  card: Readonly<{ w: number; h: number }>,
  gap: Readonly<{ x: number; y: number }>,
  least: number,
  mostRows = Infinity
): TeamGrid {
  for (let pages = 1; ; pages += 1) {
    const perPage = Math.ceil(count / pages);
    let best = { columns: 1, rows: perPage, scale: 0 };
    for (let columns = 1; columns <= perPage; columns += 1) {
      const rows = Math.ceil(perPage / columns);
      if (rows > mostRows) continue;
      const scale = Math.min(
        MOST,
        (box.w - gap.x * (columns - 1)) / columns / card.w,
        (box.h - gap.y * (rows - 1)) / rows / card.h
      );
      // Of two equal ones the wider: a screen has more room to the sides.
      if (scale >= best.scale) best = { columns, rows, scale };
    }
    if (best.scale >= least || perPage === 1) return { ...best, perPage };
  }
}
