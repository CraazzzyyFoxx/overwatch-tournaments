"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";

import { layerTitle, type DataKey } from "@/lib/cast/layer-title";
import type { CastPlaceholder } from "@/lib/cast/placeholders";
import type { CastAsset, CastLayer } from "@/types/cast.types";

/** What a layer is called where people pick one: the editor's list, the panel's addresses. */
export function useLayerTitle(assets: readonly CastAsset[]) {
  const t = useTranslations("cast.layers");
  return useMemo(() => {
    const words = {
      data: (key: DataKey) => t(`data.${key}`),
      placeholder: (name: CastPlaceholder) => (t.has(`parts.${name}`) ? t(`parts.${name}`) : name),
      emptyText: t("text"),
      file: t("file")
    };
    return (layer: CastLayer) => layerTitle(layer, assets, words);
  }, [assets, t]);
}
