"use client";

import { Trash2, Upload } from "lucide-react";
import { useTranslations } from "next-intl";

import { EmptyNote, LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { SettingGroup } from "@/components/kit/SettingRow";
import { FileButton } from "@/components/ui/file-button";
import type { CastAsset } from "@/types/cast.types";
import { AssetPreview } from "./AssetPreview";
import { ASSET_ACCEPT_ALL, useCastAssets, useUploadAsset } from "./useCastAssets";

const KILOBYTE = 1024;
const MEGABYTE = KILOBYTE * 1024;

/** Everything the community has uploaded for its scenes. */
export function CastFiles({
  workspaceId,
  onDelete
}: Readonly<{ workspaceId: number; onDelete: (asset: CastAsset) => void }>) {
  const t = useTranslations("cast.styles.files");
  const assets = useCastAssets(workspaceId);
  const upload = useUploadAsset(workspaceId);
  const size = (bytes: number) =>
    bytes < MEGABYTE
      ? t("kilobytes", { value: Math.max(1, Math.round(bytes / KILOBYTE)) })
      : t("megabytes", { value: bytes / MEGABYTE });

  return (
    <SettingGroup
      id="cast-files"
      title={t("title")}
      description={t("description")}
      immediate
      actions={
        <FileButton
          variant="outline"
          size="sm"
          accept={ASSET_ACCEPT_ALL}
          loading={upload.isPending}
          onFiles={([file]) => upload.mutate({ file })}
        >
          <Upload aria-hidden />
          {t("upload")}
        </FileButton>
      }
    >
      {assets.isPending ? (
        <Skeleton className="h-40 w-full rounded-lg" />
      ) : assets.isError ? (
        <LoadErrorNote error={assets.error} onRetry={() => void assets.refetch()} />
      ) : assets.data.length === 0 ? (
        <EmptyNote>{t("empty")}</EmptyNote>
      ) : (
        <ul className="grid grid-cols-2 gap-4 @xl:grid-cols-3 @3xl:grid-cols-4 @5xl:grid-cols-6">
          {assets.data.map((asset) => (
            <li key={asset.id} className="flex min-w-0 flex-col gap-2">
              <div className="relative aspect-video overflow-hidden rounded-lg bg-[color:var(--aqt-bg)]">
                <AssetPreview asset={asset} />
              </div>
              <div className="flex items-start gap-1">
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-body wrap-anywhere">{asset.name}</p>
                  <p className="text-caption text-[color:var(--aqt-fg-muted)]">
                    {t(`kind.${asset.kind}`)}, {size(asset.size_bytes)}
                  </p>
                </div>
                <Button
                  variant="ghost-destructive"
                  size="icon-sm"
                  aria-label={t("delete", { name: asset.name })}
                  title={t("delete", { name: asset.name })}
                  onClick={() => onDelete(asset)}
                >
                  <Trash2 aria-hidden />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </SettingGroup>
  );
}
