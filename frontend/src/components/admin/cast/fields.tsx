"use client";

import { useId, useState, type ReactNode } from "react";
import { ChevronDown } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Input } from "@craazzzyyfoxx/admin-kit/ui/input";
import { Label } from "@craazzzyyfoxx/admin-kit/ui/label";
import { Popover, PopoverContent, PopoverTrigger } from "@craazzzyyfoxx/admin-kit/ui/popover";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { ColorSwatch } from "@/components/ui/color-swatch";
import { InputGroup, InputGroupAddon } from "@/components/ui/input-group";
import { NumberInput } from "@/components/ui/number-input";
import { Switch } from "@/components/ui/switch";
import { triggerChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import { resolveCastColor, type CastPalette } from "@/lib/cast/palette";
import { cn } from "@/lib/utils";
import type { CastColor } from "@/types/cast.types";

/** A titled block of the properties column. */
export function FieldGroup({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <section className="flex flex-col gap-2" aria-label={title}>
      <h3 className="text-caption font-semibold text-[color:var(--aqt-fg-muted)]">{title}</h3>
      {children}
    </section>
  );
}

/** A label and what it names on one line. Without `htmlFor` the control says its own name. */
export function FieldRow({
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

/** The rare fields: out of the way until asked for. */
export function FoldedFields({
  title,
  open,
  onOpenChange,
  children
}: Readonly<{
  title: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  children: ReactNode;
}>) {
  return (
    <Collapsible open={open} onOpenChange={onOpenChange} className="flex flex-col gap-2">
      <CollapsibleTrigger asChild>
        <Button variant="ghost" size="sm" className="group/trigger -mx-2 justify-between px-2">
          {title}
          <ChevronDown aria-hidden className={triggerChevronClass} />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="flex flex-col gap-2">{children}</CollapsibleContent>
    </Collapsible>
  );
}

/** A number with its name inside the box: "X 200". Whole numbers within the contract's bounds. */
export function NumberField({
  label,
  value,
  min,
  max,
  onChange
}: Readonly<{
  label: string;
  value: number;
  min: number;
  max: number;
  onChange: (value: number) => void;
}>) {
  const id = useId();
  return (
    <InputGroup size="sm">
      <InputGroupAddon>
        <Label htmlFor={id} className="text-caption font-normal text-[color:var(--aqt-fg-muted)]">
          {label}
        </Label>
      </InputGroupAddon>
      <NumberInput
        id={id}
        data-slot="input-group-control"
        size="sm"
        integer
        value={value}
        min={min}
        max={max}
        className="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent text-right focus-visible:ring-0 focus-visible:ring-offset-0"
        // An emptied field is a number about to be typed, not a zero.
        onValueChange={(next) => next !== null && onChange(Math.min(max, Math.max(min, next)))}
      />
    </InputGroup>
  );
}

export function SelectField<T extends string>({
  label,
  value,
  options,
  onChange
}: Readonly<{
  label: string;
  value: T;
  options: readonly { value: T; label: string }[];
  onChange: (value: T) => void;
}>) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <Label htmlFor={id} className="text-caption font-normal text-[color:var(--aqt-fg-muted)]">
        {label}
      </Label>
      <Select value={value} onValueChange={(next) => onChange(next as T)}>
        <SelectTrigger id={id} size="sm">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

export function SwitchField({
  label,
  checked,
  onChange,
  className
}: Readonly<{
  label: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  className?: string;
}>) {
  const id = useId();
  return (
    <div className={cn("flex min-h-8 items-center gap-2", className)}>
      <Switch id={id} size="sm" checked={checked} onCheckedChange={onChange} />
      <Label htmlFor={id} className="text-caption font-normal">
        {label}
      </Label>
    </div>
  );
}

const OWNERS = ["a", "b", "event", "focus"] as const;
const SHADES = ["", "-body", "-soft", "-fill", "-dark", "-plate", "-ink"] as const;
/** What an own colour starts from when the layer wore a shade of a side. */
const OWN_START = "#ffffff";

const alphaOf = (color: string) =>
  color.length === 9 ? Math.round((parseInt(color.slice(7), 16) / 255) * 100) : 100;

export function withAlpha(color: string, percent: number): CastColor {
  const hex = color.slice(0, 7);
  if (percent >= 100) return hex as CastColor;
  return `${hex}${Math.round((percent / 100) * 255)
    .toString(16)
    .padStart(2, "0")}` as CastColor;
}

/** A shade of a side or of the event, or an own colour with transparency. */
export function ColorField({
  label,
  value,
  palette,
  compact = false,
  onChange
}: Readonly<{
  label: string;
  value: CastColor;
  palette: CastPalette;
  /** Only the swatch, for a row that has its label beside it. */
  compact?: boolean;
  onChange: (value: CastColor) => void;
}>) {
  const t = useTranslations("cast.editor.color");
  const own = value.startsWith("#");
  const hex = own ? value.slice(0, 7) : OWN_START;
  const [owner, shade = "main"] = own || value === "transparent" ? [] : value.split("-");
  const name =
    value === "transparent"
      ? t("transparent")
      : own
        ? value.slice(0, 7)
        : `${t(`owner.${owner as (typeof OWNERS)[number]}`)}, ${t(`shade.${shade as "main"}`)}`;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="outline"
          size="sm"
          className="min-w-0 justify-start px-2 font-normal"
          aria-label={`${label}: ${name}`}
          title={name}
        >
          <span
            aria-hidden
            className="size-4 shrink-0 rounded-sm border border-[color:var(--aqt-border-3)]"
            style={{ background: resolveCastColor(value, palette) }}
          />
          {compact ? null : <span className="truncate">{name}</span>}
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="flex w-64 flex-col gap-3 p-3">
        {OWNERS.map((key) => (
          <div key={key} className="flex flex-col gap-1.5">
            <p className="text-caption text-[color:var(--aqt-fg-muted)]">{t(`owner.${key}`)}</p>
            <div className="flex gap-1.5">
              {SHADES.map((suffix) => {
                const color: CastColor = `${key}${suffix}`;
                const title = t(`shade.${(suffix.slice(1) || "main") as "main"}`);
                return (
                  <Button
                    key={color}
                    variant="ghost"
                    size="icon-sm"
                    aria-label={`${t(`owner.${key}`)}, ${title}`}
                    aria-pressed={color === value}
                    title={title}
                    className="border border-[color:var(--aqt-border-3)] aria-pressed:ring-2 aria-pressed:ring-ring"
                    style={{ background: resolveCastColor(color, palette) }}
                    onClick={() => onChange(color)}
                  />
                );
              })}
            </div>
          </div>
        ))}
        <div className="flex flex-col gap-1.5">
          <p className="text-caption text-[color:var(--aqt-fg-muted)]">{t("own")}</p>
          <div className="flex items-center gap-1.5">
            <ColorSwatch
              label={t("pick")}
              value={hex}
              className="size-8"
              onValueChange={(next) => onChange(withAlpha(next, own ? alphaOf(value) : 100))}
            />
            <HexInput
              label={t("hex")}
              value={hex}
              onChange={(next) => onChange(withAlpha(next, own ? alphaOf(value) : 100))}
            />
          </div>
          {own ? (
            <NumberField
              label={t("opacity")}
              value={alphaOf(value)}
              min={0}
              max={100}
              onChange={(percent) => onChange(withAlpha(value, percent))}
            />
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  );
}

/** Takes a pasted colour, with or without `#`; anything else is put back when the field is left. */
export function HexInput({
  label,
  value,
  onChange
}: Readonly<{ label: string; value: string; onChange: (hex: string) => void }>) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <Input
      size="sm"
      aria-label={label}
      value={draft ?? value}
      maxLength={7}
      className="min-w-0 flex-1"
      onChange={(event) => {
        setDraft(event.target.value);
        const hex = /^#?([0-9a-f]{6})$/i.exec(event.target.value.trim())?.[1].toLowerCase();
        if (hex) onChange(`#${hex}`);
      }}
      onBlur={() => setDraft(null)}
    />
  );
}
