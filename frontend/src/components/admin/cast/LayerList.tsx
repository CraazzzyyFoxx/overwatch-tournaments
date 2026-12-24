"use client";

import { useState } from "react";
import {
  Eye,
  EyeOff,
  Film,
  ImageIcon,
  Lock,
  LockOpen,
  Square,
  Type,
  Database,
  type LucideIcon
} from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { SortableRows, useSortableRow } from "@/components/kit/SortableRows";
import { resolveCastColor, type CastPalette } from "@/lib/cast/palette";
import { cn } from "@/lib/utils";
import type { CastAsset, CastLayer } from "@/types/cast.types";

function layerIcon(layer: CastLayer, assets: readonly CastAsset[]): LucideIcon {
  if (layer.type === "shape") return Square;
  if (layer.type === "text") return layer.text.includes("{") ? Database : Type;
  if (layer.type === "media") {
    return assets.find((asset) => asset.id === layer.asset_id)?.kind === "video" ? Film : ImageIcon;
  }
  return layer.type === "picture" ? ImageIcon : Database;
}

/** The open scene's layers, the top one first. */
export function LayerList({
  layers,
  assets,
  selectedId,
  palette,
  titleOf,
  onSelect,
  onReorder,
  onChange
}: Readonly<{
  /** Bottom to top, as the document keeps them. */
  layers: readonly CastLayer[];
  assets: readonly CastAsset[];
  selectedId: string | null;
  palette: CastPalette;
  titleOf: (layer: CastLayer) => string;
  onSelect: (id: string) => void;
  onReorder: (topFirst: string[]) => void;
  onChange: (id: string, patch: Partial<Pick<CastLayer, "name" | "hidden" | "locked">>) => void;
}>) {
  const t = useTranslations("cast.editor.layers");
  return (
    <section className="flex min-h-0 flex-1 flex-col gap-2" aria-label={t("title")}>
      <h2 className="text-caption font-semibold text-[color:var(--aqt-fg-muted)]">{t("title")}</h2>
      {layers.length === 0 ? (
        <p className="text-caption text-[color:var(--aqt-fg-muted)]">{t("empty")}</p>
      ) : (
        <SortableRows
          items={layers.toReversed()}
          getId={(layer) => layer.id}
          onReorder={(next) => onReorder(next.map((layer) => layer.id))}
          className="-mx-2 min-h-0 flex-1 overflow-y-auto overflow-x-hidden px-1"
        >
          {(layer) => (
            <LayerRow
              key={layer.id}
              layer={layer}
              icon={layerIcon(layer, assets)}
              // Plates have no name of their own; their colour tells them apart.
              swatch={
                layer.type === "shape" && layer.box.fill
                  ? resolveCastColor(layer.box.fill, palette)
                  : undefined
              }
              title={titleOf(layer)}
              selected={layer.id === selectedId}
              onSelect={() => onSelect(layer.id)}
              onChange={(patch) => onChange(layer.id, patch)}
            />
          )}
        </SortableRows>
      )}
    </section>
  );
}

function LayerRow({
  layer,
  icon: Icon,
  swatch,
  title,
  selected,
  onSelect,
  onChange
}: Readonly<{
  layer: CastLayer;
  icon: LucideIcon;
  swatch?: string;
  title: string;
  selected: boolean;
  onSelect: () => void;
  onChange: (patch: Partial<Pick<CastLayer, "name" | "hidden" | "locked">>) => void;
}>) {
  const t = useTranslations("cast.editor.layers");
  const { ref, style, handleProps, isDragging } = useSortableRow(layer.id);
  const [renaming, setRenaming] = useState(false);
  const { onPointerDown } = handleProps as { onPointerDown?: React.PointerEventHandler };

  const rename = (value: string) => {
    setRenaming(false);
    onChange({ name: value.trim() || null });
  };

  return (
    <div
      ref={ref}
      style={style}
      className={cn(
        "group/layer flex h-9 items-center rounded-lg px-0.5",
        selected
          ? "bg-[color:color-mix(in_srgb,var(--aqt-teal)_12%,transparent)] text-[color:var(--aqt-teal)]"
          : "hover:bg-[color:var(--aqt-overlay-2)]",
        isDragging && "bg-[color:var(--aqt-card-2)]",
        layer.hidden && "opacity-60"
      )}
    >
      {/* The keyboard drags by the icon; the mouse by the whole name. */}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label={t("move", { name: title })}
        title={t("move", { name: title })}
        className={cn("cursor-grab touch-none", !selected && "text-[color:var(--aqt-fg-muted)]")}
        {...handleProps}
      >
        {swatch ? (
          <span
            aria-hidden
            className="size-4 rounded-sm border border-[color:var(--aqt-border-3)]"
            style={{ background: swatch }}
          />
        ) : (
          <Icon aria-hidden className="size-4" />
        )}
      </Button>
      {renaming ? (
        <Input
          size="sm"
          autoFocus
          aria-label={t("name")}
          defaultValue={layer.name ?? ""}
          placeholder={title}
          maxLength={80}
          className="min-w-0 flex-1"
          onBlur={(event) => rename(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter") rename(event.currentTarget.value);
            if (event.key === "Escape") {
              // Leaving the field saves it; what was typed must not go with it.
              event.currentTarget.value = layer.name ?? "";
              setRenaming(false);
            }
          }}
        />
      ) : (
        <RowButton
          aria-pressed={selected}
          title={title}
          className={cn(
            "min-w-0 flex-1 self-stretch truncate rounded-md px-1 text-caption hover:bg-transparent",
            selected && "font-semibold"
          )}
          onClick={onSelect}
          onDoubleClick={() => setRenaming(true)}
          onPointerDown={onPointerDown}
          onKeyDown={(event) => {
            if (event.key === "F2") setRenaming(true);
          }}
        >
          {title}
        </RowButton>
      )}
      <Button
        variant="ghost"
        size="icon-sm"
        aria-pressed={layer.locked}
        aria-label={t(layer.locked ? "unlock" : "lock", { name: title })}
        title={t(layer.locked ? "unlock" : "lock", { name: title })}
        className={cn(
          "text-[color:var(--aqt-fg-muted)]",
          !layer.locked &&
            "hidden group-focus-within/layer:inline-flex group-hover/layer:inline-flex pointer-coarse:inline-flex"
        )}
        onClick={() => onChange({ locked: !layer.locked })}
      >
        {layer.locked ? <Lock aria-hidden /> : <LockOpen aria-hidden />}
      </Button>
      <Button
        variant="ghost"
        size="icon-sm"
        aria-pressed={layer.hidden}
        aria-label={t(layer.hidden ? "show" : "hide", { name: title })}
        title={t(layer.hidden ? "show" : "hide", { name: title })}
        className="text-[color:var(--aqt-fg-muted)]"
        onClick={() => onChange({ hidden: !layer.hidden })}
      >
        {layer.hidden ? <EyeOff aria-hidden /> : <Eye aria-hidden />}
      </Button>
    </div>
  );
}
