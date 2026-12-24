import { resolveCastColor } from "@/lib/cast/palette";
import { shownCastGame } from "@/lib/cast/series";
import type { CastBansLayer } from "@/types/cast.types";

import { BanTiles } from "./BanTiles";
import { LayerFrame } from "./LayerFrame";
import { useCastRender } from "./render-context";

/** What one side banned on the map in play. */
export function BansLayer({ layer }: Readonly<{ layer: CastBansLayer }>) {
  const { data, palette } = useCastRender();
  const game = data?.match && shownCastGame(data.match.games);
  if (!game || game.bans[layer.side].length === 0) return null;
  return (
    <LayerFrame layer={layer}>
      <BanTiles
        heroes={game.bans[layer.side]}
        width={layer.w}
        height={layer.h}
        gap={layer.gap}
        lean={layer.lean}
        color={resolveCastColor(layer.color, palette)}
        align={layer.side === "a" ? "left" : "right"}
      />
    </LayerFrame>
  );
}
