"use client";

import { useLayoutEffect, useRef, useState } from "react";

import { CastSceneView } from "@/components/cast/CastSceneView";
import Image from "@/components/ui/image";
import type { CastData } from "@/hooks/cast/useCastData";
import { CAST_HEIGHT, CAST_WIDTH } from "@/lib/cast/scenes";
import { shownCastGame } from "@/lib/cast/series";
import type { CastAsset, CastStyleDocument } from "@/types/cast.types";
import { useSceneData } from "./preview-data";

/** A style's match scene over a map, as wide as the box it is put in. Decorative: the card says the name. */
export function SceneThumbnail({
  document,
  assets,
  data
}: Readonly<{ document: CastStyleDocument; assets: CastAsset[]; data: CastData }>) {
  const ref = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);
  useLayoutEffect(() => {
    const observer = new ResizeObserver(([entry]) =>
      setScale(entry.contentRect.width / CAST_WIDTH)
    );
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);

  const scene = document.scenes.match;
  const shown = useSceneData(scene, data);
  const mapUrl = data.match ? shownCastGame(data.match.games)?.mapUrl : null;
  return (
    <div ref={ref} aria-hidden inert className="absolute inset-0 overflow-hidden">
      {mapUrl && scene.background === null ? (
        <Image
          src={mapUrl}
          alt=""
          fill
          sizes="(min-width: 1280px) 30vw, 60vw"
          className="object-cover"
        />
      ) : null}
      <div
        className="absolute left-0 top-0 origin-top-left"
        style={{ width: CAST_WIDTH, height: CAST_HEIGHT, transform: `scale(${scale})` }}
      >
        <CastSceneView scene={scene} document={document} assets={assets} data={shown} still />
      </div>
    </div>
  );
}
