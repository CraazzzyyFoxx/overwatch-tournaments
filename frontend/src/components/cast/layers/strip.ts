import type { CastGame } from "@/lib/cast/series";

import { LEAN } from "./render-context";

/** Tiles of one series side by side across a box; the map in play is `emphasis` times as wide as the others. */
export function layoutStrip(
  games: readonly CastGame[],
  box: { w: number; h: number; gap: number; lean: boolean },
  emphasis: number
): { game: CastGame; x: number; w: number }[] {
  const overlap = (box.lean ? box.h * LEAN : 0) - box.gap;
  const weight = (game: CastGame) => (game.state === "current" ? emphasis : 1);
  const total = games.reduce((sum, game) => sum + weight(game), 0);
  const unit = (box.w + (games.length - 1) * overlap) / total;
  let x = 0;
  return games.map((game) => {
    const tile = { game, x, w: unit * weight(game) };
    x += tile.w - overlap;
    return tile;
  });
}
