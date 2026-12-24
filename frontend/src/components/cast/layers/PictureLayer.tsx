import type { CastData } from "@/hooks/cast/useCastData";
import { shownCastGame } from "@/lib/cast/series";
import type { CastPictureLayer, CastPictureSource } from "@/types/cast.types";

import { LayerFrame } from "./LayerFrame";
import { Picture } from "./Picture";
import { useCastRender } from "./render-context";

export function castPictureUrl(source: CastPictureSource, data: CastData | null): string | null {
  if (!data) return null;
  const { workspace, tournament, match } = data;
  switch (source) {
    case "cover":
      return tournament?.coverUrl ?? null;
    case "tournament_logo":
      return tournament?.logoUrl ?? null;
    case "community_logo":
      return workspace.logoUrl;
    case "map":
      return match ? (shownCastGame(match.games)?.mapUrl ?? null) : null;
    case "hero_a":
      return match?.teams.a.captainHeroUrl ?? null;
    case "hero_b":
      return match?.teams.b.captainHeroUrl ?? null;
    case "team_a":
      return match?.teams.a.logoUrl ?? null;
    case "team_b":
      return match?.teams.b.logoUrl ?? null;
  }
}

export function PictureLayer({ layer }: Readonly<{ layer: CastPictureLayer }>) {
  const src = castPictureUrl(layer.source, useCastRender().data);
  if (src === null) return null;
  return (
    <LayerFrame layer={layer}>
      <Picture
        src={src}
        fit={layer.fit}
        position={`${layer.focus_x}% ${layer.focus_y}%`}
        flip={layer.flip}
        filter={layer.gray ? "grayscale(1)" : undefined}
      />
    </LayerFrame>
  );
}
