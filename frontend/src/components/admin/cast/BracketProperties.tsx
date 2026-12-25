"use client";

import { useId, type ReactNode } from "react";
import { X } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import { Switch } from "@/components/ui/switch";
import type { CastPalette } from "@/lib/cast/palette";
import { createLayer } from "@/lib/cast/layer-factory";
import type { CastAsset, CastBracketLayer, CastColor } from "@/types/cast.types";
import { AssetPicker } from "./AssetPicker";
import { AssetPreview } from "./AssetPreview";
import { ColorField, FieldGroup, NumberField } from "./fields";

/** Twice a card as it is drawn at its largest: sharp, and cut nowhere. */
const CARD_PICTURE = { width: "944", height: "336" };
/** What a part that was hidden comes back in. */
const DEFAULTS = createLayer("bracket", { id: "defaults" });

interface GroupProps {
  layer: CastBracketLayer;
  palette: CastPalette;
  onChange: (patch: Partial<Omit<CastBracketLayer, "type">>) => void;
}

/** The match itself: its card, the number, the score. */
export function BracketCardFields({
  workspaceId,
  assets,
  layer,
  palette,
  onChange,
  onUpload
}: Readonly<
  GroupProps & {
    workspaceId: number;
    assets: readonly CastAsset[];
    /** Called as an upload starts, for what to do with the picture once it is there. */
    onUpload: (field: "card_asset_id" | "live_asset_id") => (picture: CastAsset) => void;
  }
>) {
  const t = useTranslations("cast.editor.bracket");
  return (
    <FieldGroup title={t("card")}>
      <ColorRow
        label={t("fill")}
        value={layer.card}
        palette={palette}
        onChange={(card) => onChange({ card })}
      />
      <PictureRow
        label={t("picture")}
        workspaceId={workspaceId}
        assets={assets}
        assetId={layer.card_asset_id}
        onChange={(card_asset_id) => onChange({ card_asset_id })}
        onUpload={() => onUpload("card_asset_id")}
      />
      <PictureRow
        label={t("livePicture")}
        workspaceId={workspaceId}
        assets={assets}
        assetId={layer.live_asset_id}
        onChange={(live_asset_id) => onChange({ live_asset_id })}
        onUpload={() => onUpload("live_asset_id")}
      />
      {layer.live_asset_id !== null ? (
        <ColorRow
          label={t("liveColor")}
          value={layer.live_color}
          palette={palette}
          onChange={(live_color) => onChange({ live_color })}
        />
      ) : null}
      <p className="text-caption text-[color:var(--aqt-fg-dim)]">
        {t("pictureHint", CARD_PICTURE)}
      </p>
      <PartRow
        label={t("strip")}
        value={layer.strip}
        initial={DEFAULTS.strip}
        palette={palette}
        onChange={(strip) => onChange({ strip })}
      />
      <ColorRow
        label={t("score")}
        value={layer.score}
        palette={palette}
        onChange={(score) => onChange({ score })}
      />
      <ColorRow
        label={t("winner")}
        value={layer.winner}
        palette={palette}
        onChange={(winner) => onChange({ winner })}
      />
      <NumberField
        label={t("loser")}
        value={Math.round(layer.loser_opacity * 100)}
        min={0}
        max={100}
        onChange={(percent) => onChange({ loser_opacity: percent / 100 })}
      />
      <SwitchRow
        label={t("footer")}
        checked={layer.footer}
        onChange={(footer) => onChange({ footer })}
      />
    </FieldGroup>
  );
}

/** What connects the matches and names the rounds. */
export function BracketAroundFields({ layer, palette, onChange }: Readonly<GroupProps>) {
  const t = useTranslations("cast.editor.bracket");
  return (
    <FieldGroup title={t("around")}>
      <ColorRow
        label={t("lines")}
        value={layer.lines}
        palette={palette}
        onChange={(lines) => onChange({ lines })}
      />
      <SwitchRow
        label={t("paths")}
        checked={layer.paths}
        onChange={(paths) => onChange({ paths })}
      />
      <PartRow
        label={t("rounds")}
        value={layer.rounds}
        initial={DEFAULTS.rounds}
        palette={palette}
        onChange={(rounds) => onChange({ rounds })}
      />
      {layer.rounds !== null ? (
        <ColorRow
          label={t("roundsColor")}
          value={layer.rounds_color}
          palette={palette}
          onChange={(rounds_color) => onChange({ rounds_color })}
        />
      ) : null}
    </FieldGroup>
  );
}

function Row({
  label,
  htmlFor,
  children
}: Readonly<{ label: string; htmlFor?: string; children: ReactNode }>) {
  return (
    <div className="flex min-h-8 items-center gap-2">
      {htmlFor ? (
        <Label htmlFor={htmlFor} className="min-w-0 flex-1 text-caption font-normal">
          {label}
        </Label>
      ) : (
        <span aria-hidden className="min-w-0 flex-1 text-caption">
          {label}
        </span>
      )}
      {children}
    </div>
  );
}

function ColorRow({
  label,
  ...field
}: Readonly<{
  label: string;
  value: CastColor;
  palette: CastPalette;
  onChange: (color: CastColor) => void;
}>) {
  return (
    <Row label={label}>
      <ColorField compact label={label} {...field} />
    </Row>
  );
}

function SwitchRow({
  label,
  checked,
  onChange,
  children
}: Readonly<{
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  children?: ReactNode;
}>) {
  const id = useId();
  return (
    <Row label={label} htmlFor={id}>
      {children}
      <Switch id={id} size="sm" checked={checked} onCheckedChange={onChange} />
    </Row>
  );
}

/** A part that can be hidden: its colour while it is there, and the switch. */
function PartRow({
  label,
  value,
  initial,
  palette,
  onChange
}: Readonly<{
  label: string;
  value: CastColor | null;
  initial: CastColor | null;
  palette: CastPalette;
  onChange: (color: CastColor | null) => void;
}>) {
  const t = useTranslations("cast.editor.bracket");
  return (
    <SwitchRow
      label={label}
      checked={value !== null}
      onChange={(shown) => onChange(shown ? initial : null)}
    >
      {value !== null ? (
        <ColorField
          compact
          label={t("colorOf", { part: label })}
          value={value}
          palette={palette}
          onChange={onChange}
        />
      ) : null}
    </SwitchRow>
  );
}

function PictureRow({
  label,
  workspaceId,
  assets,
  assetId,
  onChange,
  onUpload
}: Readonly<{
  label: string;
  workspaceId: number;
  assets: readonly CastAsset[];
  assetId: number | null;
  onChange: (assetId: number | null) => void;
  onUpload: () => (picture: CastAsset) => void;
}>) {
  const t = useTranslations("cast.editor.bracket");
  const asset = assets.find((candidate) => candidate.id === assetId);
  return (
    <Row label={label}>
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
        kind="image"
        assets={assets}
        side="left"
        onPick={(picked) => onChange(picked.id)}
        onUpload={onUpload}
      >
        <Button
          variant="outline"
          size="sm"
          className="px-2"
          aria-label={t(assetId === null ? "choosePicture" : "replacePicture", { part: label })}
        >
          {t(assetId === null ? "choose" : "replace")}
        </Button>
      </AssetPicker>
      {assetId !== null ? (
        <Button
          variant="ghost-destructive"
          size="icon-sm"
          aria-label={t("removePicture", { part: label })}
          title={t("removePicture", { part: label })}
          onClick={() => onChange(null)}
        >
          <X aria-hidden />
        </Button>
      ) : null}
    </Row>
  );
}
