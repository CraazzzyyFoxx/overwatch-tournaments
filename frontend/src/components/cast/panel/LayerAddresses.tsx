"use client";

import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { triggerChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useCastStyle } from "@/hooks/cast/useCastStyle";
import { useLayerTitle } from "@/hooks/cast/useLayerTitle";
import { dataLayersByScene } from "@/lib/cast/layer-title";
import { castLayerPath } from "@/lib/cast/scenes";
import { cn } from "@/lib/utils";
import type { CastAsset, CastState } from "@/types/cast.types";

import { targetClass } from "./CastButton";
import { CopyRow } from "./CopyRow";

const NO_FILES: readonly CastAsset[] = [];

/** Every part of the style on air by itself, for people who put their scenes together from pieces. */
export function LayerAddresses({ state }: Readonly<{ state: CastState }>) {
  const t = useTranslations("cast.panel.setup.single");
  const tScene = useTranslations("cast.scenes");
  const style = useCastStyle(state);
  const titleOf = useLayerTitle(style?.assets ?? NO_FILES);
  if (!style) return <Skeleton className="h-52 w-full" />;

  const scenes = dataLayersByScene(style.document);
  if (scenes.length === 0) {
    return <p className="text-caption text-[color:var(--aqt-fg-muted)]">{t("empty")}</p>;
  }
  return (
    <div className="space-y-2">
      {scenes.map(({ scene, layers }) => (
        <Collapsible key={scene} className="space-y-3">
          <CollapsibleTrigger asChild>
            <Button variant="outline" className={cn(targetClass, "group/trigger w-full justify-between")}>
              {tScene(scene)}
              <ChevronDown aria-hidden className={triggerChevronClass} />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="space-y-3 pb-3">
              {layers.map((layer) => (
                <li key={layer.id}>
                  <CopyRow
                    label={titleOf(layer)}
                    size={`${Math.round(layer.w)}x${Math.round(layer.h)}`}
                    value={`${window.location.origin}${castLayerPath(state.workspace_id, scene, layer.id)}`}
                    what={`${tScene(scene)}, ${titleOf(layer)}`}
                  />
                </li>
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      ))}
    </div>
  );
}
