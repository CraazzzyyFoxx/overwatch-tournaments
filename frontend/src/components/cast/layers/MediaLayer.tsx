import type { CastMediaLayer } from "@/types/cast.types";

import { LayerFrame } from "./LayerFrame";
import { Picture } from "./Picture";
import { useCastRender } from "./render-context";

/** An uploaded picture or a silent loop. */
export function MediaLayer({ layer }: Readonly<{ layer: CastMediaLayer }>) {
  const asset = useCastRender().assets.get(layer.asset_id);
  if (!asset) return null;
  const position = `${layer.focus_x}% ${layer.focus_y}%`;
  const filter = layer.gray ? "grayscale(1)" : undefined;
  return (
    <LayerFrame layer={layer}>
      {asset.kind === "video" ? (
        <video
          key={asset.id}
          src={asset.url}
          autoPlay
          loop
          muted
          playsInline
          style={{
            display: "block",
            width: "100%",
            height: "100%",
            objectFit: layer.fit,
            objectPosition: position,
            transform: layer.flip ? "scaleX(-1)" : undefined,
            filter
          }}
        />
      ) : (
        <Picture src={asset.url} fit={layer.fit} position={position} flip={layer.flip} filter={filter} />
      )}
    </LayerFrame>
  );
}
