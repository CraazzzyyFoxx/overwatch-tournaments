"use client";

import { useMemo } from "react";
import { skipToken, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { ApiError } from "@/lib/api/error";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { WordedError } from "@/lib/worded-error";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import castService from "@/services/cast.service";
import type { CastAsset, CastAssetKind } from "@/types/cast.types";

/** What the server takes, by kind; it checks the file itself, whatever it is called. */
const FORMATS: Record<CastAssetKind, { types: string[]; extensions: string[] }> = {
  image: {
    types: ["image/png", "image/webp", "image/jpeg", "image/gif"],
    extensions: [".png", ".webp", ".jpg", ".jpeg", ".gif"]
  },
  video: { types: ["video/webm"], extensions: [".webm"] },
  // Browsers do not agree on the types of fonts.
  font: { types: [], extensions: [".woff2", ".ttf", ".otf"] }
};
const KINDS = Object.keys(FORMATS) as CastAssetKind[];

const acceptOf = (kind: CastAssetKind) => {
  const { types, extensions } = FORMATS[kind];
  return (types.length > 0 ? types : extensions).join(",");
};
export const ASSET_ACCEPT: Record<CastAssetKind, string> = {
  image: acceptOf("image"),
  video: acceptOf("video"),
  font: acceptOf("font")
};
export const ASSET_ACCEPT_ALL = KINDS.map(acceptOf).join(",");
const MAX_BYTES = 10 * 1024 * 1024;
class FileTooBig extends Error {}
class WrongKind extends Error {}

/**
 * The chooser's own filter is a suggestion: "all files" goes around it. A file
 * the browser knows no type for is judged by its name.
 */
function isOfKind(file: File, kind: CastAssetKind): boolean {
  const { types, extensions } = FORMATS[kind];
  if (file.type && types.length > 0) return types.includes(file.type);
  const name = file.name.toLowerCase();
  return extensions.some((extension) => name.endsWith(extension));
}

export interface AssetUpload {
  file: File;
  /** The only kind the caller can use; any without it. */
  kind?: CastAssetKind;
  /**
   * Travels with the file, so the result goes where the upload was started from,
   * whatever is open or selected by then.
   */
  onUploaded?: (asset: CastAsset) => void;
}

export const hasErrorCode = (error: unknown, code: string) =>
  error instanceof ApiError && error.details.some((detail) => detail.code === code);

export function useCastAssets(workspaceId: number) {
  return useQuery({
    queryKey: castQueryKeys.assets(workspaceId),
    queryFn: () => castService.listAssets(workspaceId)
  });
}

/** What was uploaded since the page opened: known even while the library cannot be read. */
const uploadedKey = (workspaceId: number) =>
  [...castQueryKeys.assets(workspaceId), "uploaded"] as const;

const withAsset = (asset: CastAsset, assets: readonly CastAsset[]) => [
  asset,
  ...assets.filter((known) => known.id !== asset.id)
];

/** The files a style can be drawn with: the library, or without it the style's own and the new ones. */
export function useStyleAssets(workspaceId: number, own: CastAsset[]): CastAsset[] {
  const library = useCastAssets(workspaceId).data;
  const uploaded = useQuery<CastAsset[]>({
    queryKey: uploadedKey(workspaceId),
    queryFn: skipToken
  }).data;
  return useMemo(
    () => library ?? (uploaded ?? []).reduceRight((assets, asset) => withAsset(asset, assets), own),
    [library, uploaded, own]
  );
}

/** Uploads one file into the library; the same file twice is the same record. */
export function useUploadAsset(workspaceId: number) {
  const t = useTranslations("cast.styles.files");
  const queryClient = useQueryClient();
  const refuse = (reason: string) => notify.apiError(new WordedError(reason), { title: t("uploadFailed") });
  return useMutation({
    mutationFn: async ({ file, kind }: AssetUpload) => {
      if (!(kind ? [kind] : KINDS).some((wanted) => isOfKind(file, wanted))) throw new WrongKind();
      if (file.size > MAX_BYTES) throw new FileTooBig();
      return castService.uploadAsset(workspaceId, file);
    },
    meta: { suppressErrorToast: true, errorTitle: t("uploadFailed") },
    onSuccess: async (asset, { kind, onUploaded }) => {
      const list = { queryKey: castQueryKeys.assets(workspaceId), exact: true };
      // A list asked for before the upload does not have the file and must not land after it.
      await queryClient.cancelQueries(list);
      queryClient.setQueryData<CastAsset[]>(
        list.queryKey,
        (assets) => assets && withAsset(asset, assets)
      );
      queryClient.setQueryData<CastAsset[]>(uploadedKey(workspaceId), (assets = []) =>
        withAsset(asset, assets)
      );
      void queryClient.invalidateQueries(list);
      // The server goes by what is in the file, not by its name.
      if (kind && asset.kind !== kind) refuse(t(`wrongKind.${kind}`));
      else onUploaded?.(asset);
    },
    onError: (error, { file, kind }) => {
      if (error instanceof WrongKind) refuse(t(`wrongKind.${kind ?? "any"}`));
      else if (error instanceof FileTooBig) refuse(t("tooBig", { name: file.name }));
      else if (hasErrorCode(error, "cast_storage_full")) refuse(t("storageFull"));
      else notify.apiError(error, { title: t("uploadFailed") });
    }
  });
}
