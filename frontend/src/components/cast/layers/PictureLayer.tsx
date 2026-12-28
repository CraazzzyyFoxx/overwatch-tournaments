import type { CastData } from "@/hooks/cast/useCastData";
import { resolveCastColor } from "@/lib/cast/palette";
import { shownCastGame } from "@/lib/cast/series";
import type { CastPictureLayer, CastPictureSource } from "@/types/cast.types";

import { LayerFrame } from "./LayerFrame";
import { Picture } from "./Picture";
import { useCastRender } from "./render-context";

export function castPictureUrl(source: CastPictureSource, data: CastData | null): string | null {
  if (!data) return null;
  const { workspace, tournament, match, result, draft } = data;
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
    case "result_map":
      return result?.game?.mapUrl ?? null;
    case "pick_hero_1":
      return draft?.made.at(0)?.heroUrls.at(0) ?? null;
    case "pick_hero_2":
      return draft?.made.at(0)?.heroUrls.at(1) ?? null;
    case "pick_role":
      return draft?.made.at(0)?.roleIconUrl ?? null;
  }
}

export function PictureLayer({ layer }: Readonly<{ layer: CastPictureLayer }>) {
  const { data, palette } = useCastRender();
  const src = castPictureUrl(layer.source, data);
  if (src === null) return null;
  if (layer.source === "pick_role") {
    // A game's role icon is one outline in whatever colour its file has: here the layer's fill is the icon's colour.
    const { fill } = layer.box;
    return (
      <LayerFrame layer={{ ...layer, box: { ...layer.box, fill: null, fill_to: null } }}>
        <div
          style={{
            width: "100%",
            height: "100%",
            background: fill ? resolveCastColor(fill, palette) : "#ffffff",
            // The name OBS knows before version 31; every browser takes it too.
            WebkitMask: `url(${JSON.stringify(src)}) ${layer.focus_x}% ${layer.focus_y}% / ${layer.fit} no-repeat`,
            transform: layer.flip ? "scaleX(-1)" : undefined
          }}
        />
      </LayerFrame>
    );
  }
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
