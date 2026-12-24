"use client";

import { useState, type ReactElement } from "react";
import { Upload } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  Popover,
  PopoverContent,
  PopoverTitle,
  PopoverTrigger
} from "@craazzzyyfoxx/admin-kit/ui/popover";
import { FileButton } from "@/components/ui/file-button";
import type { CastAsset } from "@/types/cast.types";
import { AssetPreview } from "./AssetPreview";
import { ASSET_ACCEPT, useUploadAsset } from "./useCastAssets";

/** The community's pictures or loops, and a way to add one without leaving the scene. */
export function AssetPicker({
  workspaceId,
  kind,
  assets,
  side = "bottom",
  onPick,
  onUpload = () => onPick,
  children
}: Readonly<{
  workspaceId: number;
  kind: "image" | "video";
  assets: readonly CastAsset[];
  side?: "bottom" | "left";
  onPick: (asset: CastAsset) => void;
  /** Called as an upload starts, for what to do with the file once it is there. */
  onUpload?: () => (asset: CastAsset) => void;
  /** The trigger button. */
  children: ReactElement;
}>) {
  const t = useTranslations("cast.editor.picker");
  const [open, setOpen] = useState(false);
  /** Closes the panel before the file goes where it was meant for. */
  const closing = (take: (asset: CastAsset) => void) => (asset: CastAsset) => {
    setOpen(false);
    take(asset);
  };
  const upload = useUploadAsset(workspaceId);
  const offered = assets.filter((asset) => asset.kind === kind);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{children}</PopoverTrigger>
      <PopoverContent side={side} align="start" className="flex w-80 flex-col gap-3 p-3">
        <div className="flex items-center justify-between gap-2">
          <PopoverTitle className="text-ui font-semibold">{t(kind)}</PopoverTitle>
          <FileButton
            variant="outline"
            size="sm"
            accept={ASSET_ACCEPT[kind]}
            loading={upload.isPending}
            onFiles={([file]) => upload.mutate({ file, kind, onUploaded: closing(onUpload()) })}
          >
            <Upload aria-hidden />
            {t("upload")}
          </FileButton>
        </div>
        {offered.length === 0 ? (
          <p className="text-caption text-[color:var(--aqt-fg-muted)]">{t(`empty.${kind}`)}</p>
        ) : (
          <ul className="grid max-h-80 grid-cols-2 gap-2 overflow-y-auto">
            {offered.map((asset) => (
              <li key={asset.id}>
                <Button
                  variant="outline"
                  className="flex h-auto w-full flex-col items-stretch gap-1.5 p-1.5"
                  onClick={() => closing(onPick)(asset)}
                >
                  <span className="relative block aspect-video overflow-hidden rounded-sm bg-[color:var(--aqt-bg)]">
                    <AssetPreview asset={asset} />
                  </span>
                  <span className="truncate text-left" title={asset.name}>
                    {asset.name}
                  </span>
                </Button>
              </li>
            ))}
          </ul>
        )}
      </PopoverContent>
    </Popover>
  );
}
