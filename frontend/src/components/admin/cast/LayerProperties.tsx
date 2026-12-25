"use client";

import { useRef, useState } from "react";
import { AlignCenter, AlignLeft, AlignRight, Copy, Plus, Trash2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import { Textarea } from "@/components/ui/textarea";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { CastPalette } from "@/lib/cast/palette";
import { CAST_PLACEHOLDERS } from "@/lib/cast/placeholders";
import { cn } from "@/lib/utils";
import type {
  CastAsset,
  CastBox,
  CastLayer,
  CastMediaLayer,
  CastPictureLayer,
  CastSide,
  CastTextLayer,
  CastTextStyle
} from "@/types/cast.types";
import { AssetPicker } from "./AssetPicker";
import { BracketAroundFields, BracketCardFields } from "./BracketProperties";
import {
  ColorField,
  FieldGroup,
  FoldedFields,
  NumberField,
  SelectField,
  SwitchField
} from "./fields";
import { FontField } from "./FontField";
import { MAX_EXTENT } from "./geometry";
import { fromWords, toWords } from "./placeholder-words";

const PICTURE_SOURCES = [
  ["cover", "cover"],
  ["map", "map_picture"],
  ["result_map", "result_map"],
  ["hero_a", "hero_a"],
  ["hero_b", "hero_b"],
  ["pick_hero_1", "pick_hero_1"],
  ["pick_hero_2", "pick_hero_2"],
  ["pick_role", "pick_role"],
  ["team_a", "logo_a"],
  ["team_b", "logo_b"],
  ["tournament_logo", "tournament_logo"],
  ["community_logo", "community_logo"]
] as const satisfies readonly (readonly [CastPictureLayer["source"], string])[];

const ALIGNMENTS = [
  ["left", AlignLeft],
  ["center", AlignCenter],
  ["right", AlignRight]
] as const;

type Patch = {
  [T in CastLayer["type"]]: Partial<Omit<Extract<CastLayer, { type: T }>, "type">>;
}[CastLayer["type"]];

/** A change to a layer; as a function it is made from what the layer is by the time it arrives. */
export type LayerPatch = Partial<CastLayer> | ((layer: CastLayer) => Partial<CastLayer>);

/** An uploaded font arrives late: the rest of the style may have changed since. */
const restyled =
  (patch: Partial<CastTextStyle>): LayerPatch =>
  (current) =>
    "style" in current ? ({ style: { ...current.style, ...patch } } as Partial<CastLayer>) : {};

/** `CastTextLayer.text` of the contract. */
const MAX_TEXT = 300;

/**
 * Everything the contract lets a layer have. What people change every time is on
 * top; the rest is folded, and stays as it was folded from layer to layer.
 */
export function LayerProperties({
  workspaceId,
  layer,
  title,
  assets,
  palette,
  onChange,
  onLater,
  onDuplicate,
  onDelete
}: Readonly<{
  workspaceId: number;
  layer: CastLayer;
  title: string;
  assets: readonly CastAsset[];
  palette: CastPalette;
  /** `field` names what is edited: one field typed into is one undo step. */
  onChange: (patch: LayerPatch, field: string) => void;
  /** Starts a change that is known later, as an upload's: it is dropped when the field has changed by then. */
  onLater: (field: string) => (patch: LayerPatch) => void;
  onDuplicate: () => void;
  onDelete: () => void;
}>) {
  const t = useTranslations("cast.editor");
  const tData = useTranslations("cast.layers.data");
  const [boxOpen, setBoxOpen] = useState(false);
  const [moreOpen, setMoreOpen] = useState(false);

  const set = (patch: Patch) => onChange(patch as Partial<CastLayer>, Object.keys(patch).join());
  const uploadInto = (field: "asset_id" | "card_asset_id" | "live_asset_id") => {
    const apply = onLater(field);
    return ({ id }: CastAsset) => apply({ [field]: id } as Partial<CastLayer>);
  };
  const setBox = (patch: Partial<CastBox>) =>
    onChange({ box: { ...layer.box, ...patch } }, `box.${Object.keys(patch).join()}`);

  return (
    <>
      <div className="flex items-center gap-1">
        <h2 className="sr-only">{title}</h2>
        <NameField
          key={layer.id}
          name={layer.name}
          title={title}
          onChange={(name) => set({ name })}
        />
        <Button
          variant="ghost"
          size="icon-toolbar"
          aria-label={t("props.duplicate")}
          title={t("props.duplicate")}
          onClick={onDuplicate}
        >
          <Copy aria-hidden />
        </Button>
        <Button
          variant="ghost-destructive"
          size="icon-toolbar"
          aria-label={t("props.delete")}
          title={t("props.delete")}
          onClick={onDelete}
        >
          <Trash2 aria-hidden />
        </Button>
      </div>

      <FieldGroup title={t("props.place")}>
        <div className="grid grid-cols-2 gap-2">
          <NumberField
            label="X"
            value={layer.x}
            min={-MAX_EXTENT}
            max={MAX_EXTENT}
            onChange={(x) => set({ x })}
          />
          <NumberField
            label="Y"
            value={layer.y}
            min={-MAX_EXTENT}
            max={MAX_EXTENT}
            onChange={(y) => set({ y })}
          />
          <NumberField
            label={t("props.width")}
            value={layer.w}
            min={1}
            max={MAX_EXTENT}
            onChange={(w) => set({ w })}
          />
          <NumberField
            label={t("props.height")}
            value={layer.h}
            min={1}
            max={MAX_EXTENT}
            onChange={(h) => set({ h })}
          />
        </div>
        <NumberField
          label={t("props.opacity")}
          value={Math.round(layer.opacity * 100)}
          min={0}
          max={100}
          onChange={(percent) => set({ opacity: percent / 100 })}
        />
      </FieldGroup>

      {layer.type === "text" ? (
        <TextValue key={`value:${layer.id}`} layer={layer} onChange={(text) => set({ text })} />
      ) : null}

      {layer.type === "media" ? (
        <FieldGroup title={t("props.file")}>
          <FileChoice
            key={layer.id}
            workspaceId={workspaceId}
            layer={layer}
            assets={assets}
            onChange={(asset_id) => set({ asset_id })}
            onUpload={() => uploadInto("asset_id")}
          />
        </FieldGroup>
      ) : null}
      {layer.type === "picture" ? (
        <SelectField
          label={t("props.source")}
          value={layer.source}
          options={PICTURE_SOURCES.map(([value, key]) => ({ value, label: tData(key) }))}
          onChange={(source) => set({ source })}
        />
      ) : null}
      {layer.type === "media" || layer.type === "picture" ? (
        <FieldGroup title={t("props.picture")}>
          <SelectField
            label={t("props.imageFit")}
            value={layer.fit}
            options={(["cover", "contain"] as const).map((value) => ({
              value,
              label: t(`imageFit.${value}`)
            }))}
            onChange={(fit) => set({ fit })}
          />
          {layer.fit === "cover" ? (
            <div className="grid grid-cols-2 gap-2">
              <NumberField
                label={t("props.focusX")}
                value={layer.focus_x}
                min={0}
                max={100}
                onChange={(focus_x) => set({ focus_x })}
              />
              <NumberField
                label={t("props.focusY")}
                value={layer.focus_y}
                min={0}
                max={100}
                onChange={(focus_y) => set({ focus_y })}
              />
            </div>
          ) : null}
          <div className="grid grid-cols-2 gap-x-2">
            <SwitchField
              label={t("props.gray")}
              checked={layer.gray}
              onChange={(gray) => set({ gray })}
            />
            <SwitchField
              label={t("props.flip")}
              checked={layer.flip}
              onChange={(flip) => set({ flip })}
            />
          </div>
        </FieldGroup>
      ) : null}

      {layer.type === "bans" || layer.type === "roster" ? (
        <SelectField<CastSide>
          label={t("props.side")}
          value={layer.side}
          options={(["a", "b"] as const).map((value) => ({ value, label: t(`side.${value}`) }))}
          onChange={(side) => set({ side })}
        />
      ) : null}
      {layer.type === "bans" || layer.type === "series" || layer.type === "board" ? (
        <div className="grid grid-cols-2 gap-2">
          <NumberField
            label={t("props.gap")}
            value={layer.gap}
            min={-100}
            max={200}
            onChange={(gap) => set({ gap })}
          />
          <SwitchField
            label={t("props.leanItems")}
            checked={layer.lean}
            onChange={(lean) => set({ lean })}
          />
        </div>
      ) : null}
      {layer.type === "bans" ? (
        <LabelledColor
          label={t("props.strike")}
          value={layer.color}
          palette={palette}
          onChange={(color) => set({ color })}
        />
      ) : null}
      {layer.type === "roster" ? (
        <>
          <div className="flex flex-col">
            <SwitchField
              label={t("props.showRole")}
              checked={layer.show_role}
              onChange={(show_role) => set({ show_role })}
            />
            <SwitchField
              label={t("props.showRank")}
              checked={layer.show_rank}
              onChange={(show_rank) => set({ show_rank })}
            />
            <SwitchField
              label={t("props.showHeroes")}
              checked={layer.show_heroes}
              onChange={(show_heroes) => set({ show_heroes })}
            />
          </div>
          <LabelledColor
            label={t("props.captain")}
            value={layer.captain_color}
            palette={palette}
            onChange={(captain_color) => set({ captain_color })}
          />
        </>
      ) : null}
      {layer.type === "sponsors" ? (
        <FieldGroup title={t("props.align")}>
          <Alignment value={layer.align} onChange={(align) => set({ align })} />
          <NumberField
            label={t("props.gap")}
            value={layer.gap}
            min={0}
            max={400}
            onChange={(gap) => set({ gap })}
          />
        </FieldGroup>
      ) : null}

      {layer.type === "banner" || layer.type === "mvp" ? (
        <>
          <SelectField
            label={t("props.plate")}
            value={layer.fill === null ? "team" : "own"}
            options={(["team", "own"] as const).map((value) => ({
              value,
              label: t(`plateFill.${value}`)
            }))}
            onChange={(kind) => set({ fill: kind === "team" ? null : "event-plate" })}
          />
          {layer.fill !== null ? (
            <LabelledColor
              label={t("props.fillFrom")}
              value={layer.fill}
              palette={palette}
              onChange={(fill) => set({ fill })}
            />
          ) : null}
        </>
      ) : null}
      {layer.type === "result" || layer.type === "picks" ? (
        <>
          <div className={cn("grid gap-2", layer.type === "picks" && "grid-cols-2")}>
            {layer.type === "picks" ? (
              <NumberField
                label={t("props.rows")}
                value={layer.rows}
                min={1}
                max={12}
                onChange={(rows) => set({ rows })}
              />
            ) : null}
            <NumberField
              label={t("props.gap")}
              value={layer.gap}
              min={-100}
              max={200}
              onChange={(gap) => set({ gap })}
            />
          </div>
          <LabelledColor
            label={t("props.row")}
            value={layer.row}
            palette={palette}
            onChange={(row) => set({ row })}
          />
        </>
      ) : null}

      {layer.type === "bracket" ? (
        <BracketCardFields
          key={`card:${layer.id}`}
          workspaceId={workspaceId}
          assets={assets}
          layer={layer}
          palette={palette}
          onChange={set}
          onUpload={uploadInto}
        />
      ) : null}

      {"style" in layer ? (
        <TextStyle
          key={`style:${layer.id}`}
          workspaceId={workspaceId}
          layer={layer}
          assets={assets}
          palette={palette}
          open={moreOpen}
          onOpenChange={setMoreOpen}
          onWrap={layer.type === "text" ? (wrap) => set({ wrap }) : undefined}
          onChange={(patch) => onChange(restyled(patch), `style.${Object.keys(patch).join()}`)}
          onFontUpload={() => {
            const apply = onLater("style.font");
            return (font) => apply(restyled({ font }));
          }}
        />
      ) : null}

      {layer.type === "bracket" ? (
        <BracketAroundFields layer={layer} palette={palette} onChange={set} />
      ) : null}

      {layer.type === "shape" ? (
        <FieldGroup title={t("props.box")}>
          <BoxFields box={layer.box} palette={palette} onChange={setBox} />
        </FieldGroup>
      ) : (
        <FoldedFields title={t("props.box")} open={boxOpen} onOpenChange={setBoxOpen}>
          <BoxFields box={layer.box} palette={palette} onChange={setBox} />
        </FoldedFields>
      )}
    </>
  );
}

/** Shows what the layer is called anyway; its default name, or none, is not a name of its own. */
function NameField({
  name,
  title,
  onChange
}: Readonly<{ name: string | null; title: string; onChange: (name: string | null) => void }>) {
  const t = useTranslations("cast.editor.layers");
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      size="sm"
      aria-label={t("name")}
      value={draft ?? name ?? title}
      placeholder={title}
      maxLength={80}
      className="min-w-0 flex-1"
      onFocus={(event) => event.target.select()}
      onChange={(event) => {
        const typed = event.target.value;
        setDraft(typed);
        onChange(typed.trim() === "" || typed === title ? null : typed);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}

function LabelledColor({ label, ...field }: Readonly<React.ComponentProps<typeof ColorField>>) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <p aria-hidden className="text-caption text-[color:var(--aqt-fg-muted)]">
        {label}
      </p>
      <ColorField label={label} {...field} />
    </div>
  );
}

function Alignment({
  value,
  onChange
}: Readonly<{ value: CastTextStyle["align"]; onChange: (value: CastTextStyle["align"]) => void }>) {
  const t = useTranslations("cast.editor");
  return (
    <ToggleGroup
      size="sm"
      value={value}
      onValueChange={(next) => onChange(next as CastTextStyle["align"])}
      aria-label={t("props.align")}
      className="w-full"
    >
      {ALIGNMENTS.map(([align, Icon]) => (
        <ToggleGroupItem
          key={align}
          value={align}
          aria-label={t(`align.${align}`)}
          title={t(`align.${align}`)}
          className="flex-1"
        >
          <Icon aria-hidden className="size-4" />
        </ToggleGroupItem>
      ))}
    </ToggleGroup>
  );
}

function FileChoice({
  workspaceId,
  layer,
  assets,
  onChange,
  onUpload
}: Readonly<{
  workspaceId: number;
  layer: CastMediaLayer;
  assets: readonly CastAsset[];
  onChange: (assetId: number) => void;
  onUpload: () => (asset: CastAsset) => void;
}>) {
  const t = useTranslations("cast.editor");
  const asset = assets.find((candidate) => candidate.id === layer.asset_id);
  return (
    <AssetPicker
      workspaceId={workspaceId}
      kind={asset?.kind === "video" ? "video" : "image"}
      assets={assets}
      side="left"
      onPick={(picked) => onChange(picked.id)}
      onUpload={onUpload}
    >
      <Button variant="outline" size="sm" className="justify-start" title={t("props.replace")}>
        <span className="truncate">{asset?.name ?? t("add.file")}</span>
      </Button>
    </AssetPicker>
  );
}

function TextValue({
  layer,
  onChange
}: Readonly<{ layer: CastTextLayer; onChange: (text: string) => void }>) {
  const t = useTranslations("cast.editor");
  const label = useTranslations("cast.render.placeholders");
  const ref = useRef<HTMLTextAreaElement>(null);
  const value = toWords(layer.text, label);
  const [tooLong, setTooLong] = useState(false);

  /** All of it or nothing: cutting the end off would lose text the reader may not even see. */
  const change = (words: string) => {
    const text = fromWords(words, label);
    const fits = text.length <= MAX_TEXT;
    setTooLong(!fits);
    if (fits) onChange(text);
    return fits;
  };

  const insert = (name: (typeof CAST_PLACEHOLDERS)[number]) => {
    const field = ref.current;
    const at = field?.selectionStart ?? value.length;
    const token = `{${label(name)}}`;
    if (!change(value.slice(0, at) + token + value.slice(field?.selectionEnd ?? at))) return;
    // After React has put the new value in, the caret goes behind what was inserted.
    requestAnimationFrame(() => field?.setSelectionRange(at + token.length, at + token.length));
  };

  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center justify-between gap-2">
        <Label
          htmlFor={`${layer.id}-text`}
          className="text-caption font-semibold text-[color:var(--aqt-fg-muted)]"
        >
          {t("props.text")}
        </Label>
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="xs">
              <Plus aria-hidden />
              {t("props.insert")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              ref.current?.focus();
            }}
          >
            {CAST_PLACEHOLDERS.map((name) => (
              <DropdownMenuItem key={name} onSelect={() => insert(name)}>
                {label(name)}
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <Textarea
        ref={ref}
        id={`${layer.id}-text`}
        rows={2}
        value={value}
        className="min-h-14"
        aria-describedby={tooLong ? `${layer.id}-text-limit` : undefined}
        onChange={(event) => change(event.target.value)}
        onBlur={() => setTooLong(false)}
      />
      {tooLong ? (
        <p id={`${layer.id}-text-limit`} role="alert" className="text-caption text-danger">
          {t("props.tooLong", { max: MAX_TEXT })}
        </p>
      ) : null}
    </div>
  );
}

function TextStyle({
  workspaceId,
  layer,
  assets,
  palette,
  open,
  onOpenChange,
  onWrap,
  onChange,
  onFontUpload
}: Readonly<{
  workspaceId: number;
  layer: Extract<CastLayer, { style: CastTextStyle }>;
  assets: readonly CastAsset[];
  palette: CastPalette;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Only a caption may break into lines. */
  onWrap?: (wrap: boolean) => void;
  onChange: (patch: Partial<CastTextStyle>) => void;
  onFontUpload: () => (font: CastTextStyle["font"]) => void;
}>) {
  const t = useTranslations("cast.editor");
  const { style } = layer;
  // On a team's colour the text is dark or white by itself.
  const autoColor = (layer.type === "banner" || layer.type === "mvp") && layer.fill === null;
  return (
    <>
      <FontField
        workspaceId={workspaceId}
        assets={assets}
        value={style.font}
        onChange={(font) => onChange({ font })}
        onUpload={onFontUpload}
      />
      <div className={cn("grid gap-2", !autoColor && "grid-cols-2")}>
        <NumberField
          label={t("props.size")}
          value={style.size}
          min={8}
          // The rows of the bracket's cards have a height of their own: larger names stop growing there.
          max={layer.type === "bracket" ? 26 : 600}
          onChange={(size) => onChange({ size })}
        />
        {autoColor ? (
          <p className="text-caption text-[color:var(--aqt-fg-dim)]">{t("props.autoColor")}</p>
        ) : (
          <ColorField
            label={t("props.color")}
            value={style.color}
            palette={palette}
            onChange={(color) => onChange({ color })}
          />
        )}
      </div>
      {/* A plate stands at the side of its layer the text is aligned to, and comes in from there. */}
      {layer.type === "text" || layer.type === "banner" ? (
        <>
          <Alignment value={style.align} onChange={(align) => onChange({ align })} />
          <SelectField
            label={t("props.fit")}
            value={style.fit}
            options={(["shrink", "cut"] as const).map((value) => ({
              value,
              label: t(`fit.${value}`)
            }))}
            onChange={(fit) => onChange({ fit })}
          />
        </>
      ) : null}
      <FoldedFields title={t("props.moreText")} open={open} onOpenChange={onOpenChange}>
        <SelectField
          label={t("props.weight")}
          value={String(style.weight)}
          options={([400, 600, 700, 900] as const).map((weight) => ({
            value: String(weight),
            label: t(`weight.${weight}`)
          }))}
          onChange={(weight) => onChange({ weight: Number(weight) as CastTextStyle["weight"] })}
        />
        <NumberField
          label={t("props.spacing")}
          value={style.spacing}
          min={-20}
          max={60}
          onChange={(spacing) => onChange({ spacing })}
        />
        <div className="grid grid-cols-2 gap-x-2">
          <SwitchField
            label={t("props.uppercase")}
            checked={style.uppercase}
            onChange={(uppercase) => onChange({ uppercase })}
          />
          <SwitchField
            label={t("props.lean")}
            checked={style.lean}
            onChange={(lean) => onChange({ lean })}
          />
          <SwitchField
            label={t("props.shadow")}
            checked={style.shadow}
            onChange={(shadow) => onChange({ shadow })}
          />
          {onWrap && layer.type === "text" ? (
            <SwitchField label={t("props.wrap")} checked={layer.wrap} onChange={onWrap} />
          ) : null}
        </div>
      </FoldedFields>
    </>
  );
}

const FILLS = ["none", "color", "gradient"] as const;

function BoxFields({
  box,
  palette,
  onChange
}: Readonly<{ box: CastBox; palette: CastPalette; onChange: (patch: Partial<CastBox>) => void }>) {
  const t = useTranslations("cast.editor");
  const kind = box.fill === null ? "none" : box.fill_to === null ? "color" : "gradient";
  return (
    <>
      <SelectField
        label={t("props.fill")}
        value={kind}
        options={FILLS.map((value) => ({ value, label: t(`fill.${value}`) }))}
        onChange={(next) =>
          onChange({
            fill: next === "none" ? null : (box.fill ?? "event-plate"),
            fill_to: next === "gradient" ? (box.fill_to ?? "transparent") : null
          })
        }
      />
      {box.fill !== null ? (
        <div className={cn("grid gap-2", box.fill_to !== null && "grid-cols-2")}>
          <ColorField
            label={t("props.fillFrom")}
            value={box.fill}
            palette={palette}
            onChange={(fill) => onChange({ fill })}
          />
          {box.fill_to !== null ? (
            <ColorField
              label={t("props.fillTo")}
              value={box.fill_to}
              palette={palette}
              onChange={(fill_to) => onChange({ fill_to })}
            />
          ) : null}
        </div>
      ) : null}
      {box.fill_to !== null ? (
        <NumberField
          label={t("props.angle")}
          value={box.angle}
          min={0}
          max={360}
          onChange={(angle) => onChange({ angle })}
        />
      ) : null}
      <NumberField
        label={t("props.radius")}
        value={box.radius}
        min={0}
        max={960}
        onChange={(radius) => onChange({ radius })}
      />
      <SelectField
        label={t("props.leanSides")}
        value={box.lean}
        options={(["none", "left", "right", "both"] as const).map((value) => ({
          value,
          label: t(`lean.${value}`)
        }))}
        onChange={(lean) => onChange({ lean })}
      />
      <SelectField
        label={t("props.fade")}
        value={box.fade}
        options={(["none", "left", "right", "top", "bottom"] as const).map((value) => ({
          value,
          label: t(`fade.${value}`)
        }))}
        onChange={(fade) => onChange({ fade })}
      />
      {box.fade !== "none" ? (
        <NumberField
          label={t("props.fadeSize")}
          value={box.fade_size}
          min={1}
          max={100}
          onChange={(fade_size) => onChange({ fade_size })}
        />
      ) : null}
    </>
  );
}
