"use client";

import { useId, type ReactNode } from "react";
import { useTranslations } from "next-intl";

import { Switch } from "@/components/ui/switch";
import type { CastPalette } from "@/lib/cast/palette";
import { createLayer } from "@/lib/cast/layer-factory";
import type { CastAsset, CastBracketLayer, CastColor } from "@/types/cast.types";
import { ColorField, FieldGroup, FieldRow, NumberField } from "./fields";
import { FileRow } from "./FileRow";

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
      <FileRow
        label={t("picture")}
        kind="image"
        workspaceId={workspaceId}
        assets={assets}
        assetId={layer.card_asset_id}
        onChange={(card_asset_id) => onChange({ card_asset_id })}
        onUpload={() => onUpload("card_asset_id")}
      />
      <FileRow
        label={t("livePicture")}
        kind="image"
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
    <FieldRow label={label}>
      <ColorField compact label={label} {...field} />
    </FieldRow>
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
    <FieldRow label={label} htmlFor={id}>
      {children}
      <Switch id={id} size="sm" checked={checked} onCheckedChange={onChange} />
    </FieldRow>
  );
}

/** A part that can be hidden: its colour while it is there, and the switch. */
export function PartRow({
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
