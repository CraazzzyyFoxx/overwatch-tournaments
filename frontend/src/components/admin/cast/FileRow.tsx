"use client";

import { X } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import type { CastAsset } from "@/types/cast.types";
import { AssetPicker } from "./AssetPicker";
import { AssetPreview } from "./AssetPreview";
import { FieldRow } from "./fields";

/** A file that may be missing: what is chosen, the way to another one, and the way to none. */
export function FileRow({
  label,
  kind,
  workspaceId,
  assets,
  assetId,
  onChange,
  onUpload
}: Readonly<{
  label: string;
  kind: "image" | "video";
  workspaceId: number;
  assets: readonly CastAsset[];
  assetId: number | null;
  onChange: (assetId: number | null) => void;
  /** Called as an upload starts, for what to do with the file once it is there. */
  onUpload: () => (file: CastAsset) => void;
}>) {
  const t = useTranslations("cast.editor.fileRow");
  const asset = assets.find((candidate) => candidate.id === assetId);
  return (
    <FieldRow label={label}>
      {asset ? (
        <span
          title={asset.name}
          className="relative h-6 w-10 shrink-0 overflow-hidden rounded-sm bg-[color:var(--aqt-bg)]"
        >
          <AssetPreview asset={asset} />
        </span>
      ) : null}
      <AssetPicker
        workspaceId={workspaceId}
        kind={kind}
        assets={assets}
        side="left"
        onPick={(picked) => onChange(picked.id)}
        onUpload={onUpload}
      >
        <Button
          variant="outline"
          size="sm"
          className="px-2"
          aria-label={t(`${assetId === null ? "chooseOf" : "replaceOf"}.${kind}`, { part: label })}
        >
          {t(assetId === null ? "choose" : "replace")}
        </Button>
      </AssetPicker>
      {assetId !== null ? (
        <Button
          variant="ghost-destructive"
          size="icon-sm"
          aria-label={t(`removeOf.${kind}`, { part: label })}
          title={t(`removeOf.${kind}`, { part: label })}
          onClick={() => onChange(null)}
        >
          <X aria-hidden />
        </Button>
      ) : null}
    </FieldRow>
  );
}
