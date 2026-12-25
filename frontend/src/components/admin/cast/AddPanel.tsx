"use client";

import { Database, Film, ImageIcon, Type } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import type { DataKey } from "@/lib/cast/layer-title";
import type { CastAsset } from "@/types/cast.types";
import { AssetPicker } from "./AssetPicker";
import { MAX_LAYERS } from "./editor-state";
import { DATA_GROUPS } from "./layer-catalogue";

/** The four ways to put something on the scene. */
export function AddPanel({
  workspaceId,
  assets,
  full,
  onAddFile,
  onAddText,
  onAddData
}: Readonly<{
  workspaceId: number;
  assets: readonly CastAsset[];
  /** The scene holds as many layers as it may. */
  full: boolean;
  onAddFile: (asset: CastAsset) => void;
  onAddText: () => void;
  onAddData: (key: DataKey) => void;
}>) {
  const t = useTranslations("cast.editor");
  const tData = useTranslations("cast.layers.data");
  return (
    <section className="flex flex-col gap-2" aria-label={t("add.title")}>
      <h2 className="text-caption font-semibold text-[color:var(--aqt-fg-muted)]">
        {t("add.title")}
      </h2>
      <div className="grid grid-cols-2 gap-2">
        <AssetPicker workspaceId={workspaceId} kind="image" assets={assets} onPick={onAddFile}>
          <Button variant="outline" className="px-2" disabled={full}>
            <ImageIcon aria-hidden />
            {t("add.image")}
          </Button>
        </AssetPicker>
        <AssetPicker workspaceId={workspaceId} kind="video" assets={assets} onPick={onAddFile}>
          <Button variant="outline" className="px-2" disabled={full}>
            <Film aria-hidden />
            {t("add.video")}
          </Button>
        </AssetPicker>
        <Button variant="outline" className="px-2" disabled={full} onClick={onAddText}>
          <Type aria-hidden />
          {t("add.text")}
        </Button>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="outline" className="px-2" disabled={full}>
              <Database aria-hidden />
              {t("add.data")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start" className="w-190">
            {/* Columns of their own: under the menu's height limit they would run out sideways, not scroll. */}
            <div className="columns-4 gap-2">
              {DATA_GROUPS.map((group) => (
                <DropdownMenuGroup key={group.key} className="mb-2 break-inside-avoid">
                  <DropdownMenuLabel>{t(`dataGroups.${group.key}`)}</DropdownMenuLabel>
                  {group.items.map((key) => (
                    <DropdownMenuItem key={key} onSelect={() => onAddData(key)}>
                      {tData(key)}
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuGroup>
              ))}
            </div>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {full ? (
        <p className="text-caption text-[color:var(--aqt-fg-muted)]">
          {t("add.full", { max: MAX_LAYERS })}
        </p>
      ) : null}
    </section>
  );
}
