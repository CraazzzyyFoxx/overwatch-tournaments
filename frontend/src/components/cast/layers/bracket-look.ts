import { castAlpha, inkOn, resolveCastColor, type CastPalette } from "@/lib/cast/palette";
import type { CastAsset, CastBracketLayer, CastSide } from "@/types/cast.types";

interface Fill {
  fill: string;
  /** Dark or white, whichever reads on the fill; the layer's own text colour where the fill hardly covers the card. */
  ink: string;
}

/** A bracket layer's settings as CSS values, for the tree and the table alike. */
export interface BracketLook {
  ink: string;
  card: string;
  /** `url(…)` or `none`. */
  cardImage: string;
  /** What the match on air wears instead of its teams' colours. */
  liveImage: string | null;
  /** Names and scores on that picture. */
  liveInk: string;
  strip: Fill | null;
  score: Fill;
  winner: Fill;
  lines: string;
  rounds: string | null;
  /** Over the tables too: these texts stand on the scene, not on a card. */
  roundsInk: string;
  sides: Record<CastSide, Fill>;
}

/** Under a see-through card nobody knows what is there; most broadcasts are dark. */
const UNDER = "#0c0d12";

export function bracketLook(
  layer: CastBracketLayer,
  palette: CastPalette,
  assets: ReadonlyMap<number, CastAsset>
): BracketLook {
  const card = resolveCastColor(layer.card, palette);
  const under = card.length === 7 ? card : UNDER;
  const own = resolveCastColor(layer.style.color, palette);
  // Through such a fill one sees the card, maybe a picture, and only the organizer knows what reads on it.
  const filled = (fill: string): Fill => ({ fill, ink: castAlpha(fill) < 0.5 ? own : inkOn(fill, under) });
  const image = (id: number | null) => {
    const asset = id === null ? undefined : assets.get(id);
    // A video would run once per card.
    return asset?.kind === "image" ? `url(${JSON.stringify(asset.url)})` : null;
  };
  return {
    ink: own,
    card,
    cardImage: image(layer.card_asset_id) ?? "none",
    liveImage: image(layer.live_asset_id),
    liveInk: resolveCastColor(layer.live_color, palette),
    strip: layer.strip && filled(resolveCastColor(layer.strip, palette)),
    score: filled(resolveCastColor(layer.score, palette)),
    winner: filled(resolveCastColor(layer.winner, palette)),
    lines: resolveCastColor(layer.lines, palette),
    rounds: layer.rounds && resolveCastColor(layer.rounds, palette),
    roundsInk: resolveCastColor(layer.rounds_color, palette),
    sides: { a: filled(palette.a.main), b: filled(palette.b.main) }
  };
}
