"use client";

import { useTranslations } from "next-intl";

import { CopyButton } from "@craazzzyyfoxx/admin-kit/kit/Clipboard";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { castLayerPath } from "@/lib/cast/scenes";
import type { CastLayer, CastSceneKey } from "@/types/cast.types";

/** Takes the same room whatever it says: the canvas above must not resize under a drag. */
export const ADDRESS_PX = 104;

/** The selected layer by itself, as OBS or another site opens it, and what is different there right now. */
export function LayerAddress({
  workspaceId,
  scene,
  layer,
  differs
}: Readonly<{
  workspaceId: number;
  scene: CastSceneKey;
  layer: CastLayer | undefined;
  /** Why the address shows something else than the canvas; `style` is another style on air, `newer` a later save of this one. */
  differs: "style" | "newer" | "unsaved" | null;
}>) {
  const t = useTranslations("cast.editor.address");
  return (
    <div
      className="flex flex-col gap-1.5 overflow-clip text-caption"
      style={{ height: ADDRESS_PX }}
    >
      {layer ? (
        <>
          <div className="flex justify-between gap-4 text-[color:var(--aqt-fg-muted)]">
            <p className="truncate">{t("title")}</p>
            <p className="aqt-tnum shrink-0">
              {t("size", { width: String(layer.w), height: String(layer.h) })}
            </p>
          </div>
          <div className="flex items-center gap-2">
            <Input
              readOnly
              size="sm"
              aria-label={t("title")}
              value={window.location.origin + castLayerPath(workspaceId, scene, layer.id)}
              className="min-w-0 flex-1"
              onFocus={(event) => event.target.select()}
            />
            <CopyButton
              value={window.location.origin + castLayerPath(workspaceId, scene, layer.id)}
              label={t("copy")}
            />
          </div>
          {differs ? (
            <p role="status" className="line-clamp-2 text-warning">
              {t(differs)}
            </p>
          ) : null}
        </>
      ) : (
        <p className="text-[color:var(--aqt-fg-dim)]">{t("pick")}</p>
      )}
    </div>
  );
}
