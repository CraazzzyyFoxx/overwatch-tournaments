"use client";

import { Upload } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { FileButton } from "@/components/ui/file-button";
import { castQueryKeys } from "@/lib/cast/query-keys";
import type { CastAsset, CastFont } from "@/types/cast.types";
import { SelectField } from "./fields";
import { fontHasCyrillic } from "./font-check";
import { ASSET_ACCEPT, useUploadAsset } from "./useCastAssets";

/** The site's two faces, those of the themes, the community's own, and a way to bring one more. */
export function FontField({
  workspaceId,
  assets,
  value,
  onChange,
  onUpload
}: Readonly<{
  workspaceId: number;
  assets: readonly CastAsset[];
  value: CastFont;
  onChange: (font: CastFont) => void;
  /** Called as an upload starts, for what to do with the font once it is there. */
  onUpload: () => (font: CastFont) => void;
}>) {
  const t = useTranslations("cast.editor.font");
  const upload = useUploadAsset(workspaceId);
  const fonts = assets.filter((asset) => asset.kind === "font");
  const chosen = fonts.find((asset) => value === `asset:${asset.id}`);
  const cyrillic = useQuery({
    queryKey: [...castQueryKeys.assets(workspaceId), chosen?.id, "cyrillic"],
    queryFn: () => fontHasCyrillic(chosen!),
    enabled: chosen !== undefined,
    staleTime: Infinity,
    retry: false,
    meta: { suppressErrorToast: true }
  });

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-end gap-2">
        <div className="min-w-0 flex-1">
          <SelectField
            label={t("title")}
            value={value}
            options={[
              { value: "onest", label: "Onest" },
              { value: "inter", label: "Inter" },
              { value: "wide", label: "Unbounded" },
              { value: "slim", label: "Sofia Sans Extra Condensed" },
              ...fonts.map((asset) => ({ value: `asset:${asset.id}` as const, label: asset.name }))
            ]}
            onChange={onChange}
          />
        </div>
        <FileButton
          variant="outline"
          size="icon-toolbar"
          accept={ASSET_ACCEPT.font}
          loading={upload.isPending}
          aria-label={t("upload")}
          title={t("upload")}
          onFiles={([file]) => {
            const apply = onUpload();
            upload.mutate({ file, kind: "font", onUploaded: ({ id }) => apply(`asset:${id}`) });
          }}
        >
          {upload.isPending ? null : <Upload aria-hidden />}
        </FileButton>
      </div>
      {cyrillic.data === false ? (
        <p role="status" className="text-caption text-warning">
          {t("noCyrillic")}
        </p>
      ) : null}
      {cyrillic.isError ? (
        <p role="alert" className="text-caption text-danger">
          {t("broken")}
        </p>
      ) : null}
    </div>
  );
}
