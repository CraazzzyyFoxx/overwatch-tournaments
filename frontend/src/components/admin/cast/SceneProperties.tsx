"use client";

import { useTranslations } from "next-intl";

import { ColorSwatch } from "@/components/ui/color-swatch";
import type { CastPalette } from "@/lib/cast/palette";
import type { CastBackdrop, CastColor, CastColors } from "@/types/cast.types";
import { ColorField, FieldGroup, HexInput, SelectField, SwitchField } from "./fields";

const OWNERS = ["a", "b", "event"] as const;
const BACKDROPS = [
  "none",
  "sun",
  "dusk",
  "dots",
  "dots-ink",
  "dots-paper",
  "dots-split",
  "beams",
  "beams-teams"
] as const satisfies readonly (CastBackdrop | "none")[];

/** Nothing is selected: the scene's background, then what the whole style shares: its three colours and its motion. */
export function SceneProperties({
  title,
  background,
  backdrop,
  colors,
  motion,
  palette,
  onBackground,
  onBackdrop,
  onColors,
  onMotion
}: Readonly<{
  title: string;
  background: CastColor | null;
  backdrop: CastBackdrop | null;
  colors: CastColors;
  motion: boolean;
  palette: CastPalette;
  onBackground: (background: CastColor | null) => void;
  onBackdrop: (backdrop: CastBackdrop | null) => void;
  onColors: (colors: Partial<CastColors>, field: string) => void;
  onMotion: (motion: boolean) => void;
}>) {
  const t = useTranslations("cast.editor");
  return (
    <>
      <h2 className="font-display text-heading font-bold">{t("scene.title", { name: title })}</h2>
      <FieldGroup title={t("scene.background")}>
        <SelectField
          label={t("scene.backgroundKind")}
          value={background === null ? "none" : "color"}
          options={(["none", "color"] as const).map((value) => ({
            value,
            label: t(`scene.${value}`)
          }))}
          onChange={(kind) => onBackground(kind === "none" ? null : "event-plate")}
        />
        {background !== null ? (
          <ColorField
            label={t("scene.background")}
            value={background}
            palette={palette}
            onChange={onBackground}
          />
        ) : null}
        <SelectField
          label={t("scene.backdrop")}
          value={backdrop ?? "none"}
          options={BACKDROPS.map((value) => ({ value, label: t(`backdrop.${value}`) }))}
          onChange={(kind) => onBackdrop(kind === "none" ? null : kind)}
        />
        {backdrop !== null ? (
          <p className="text-caption text-[color:var(--aqt-fg-dim)]">{t("scene.backdropHint")}</p>
        ) : null}
      </FieldGroup>
      <FieldGroup title={t("scene.colors")}>
        <p className="text-caption text-[color:var(--aqt-fg-dim)]">{t("scene.colorsHint")}</p>
        {OWNERS.map((owner) => {
          const own = colors[owner];
          const set = (hex: string | null) => onColors({ [owner]: hex }, owner);
          return (
            <div key={owner} className="flex flex-col gap-2">
              <SelectField
                label={t(`color.owner.${owner}`)}
                value={own === null ? "auto" : "own"}
                options={[
                  {
                    value: "auto" as const,
                    label: t(owner === "event" ? "scene.autoEvent" : "scene.autoSide")
                  },
                  { value: "own" as const, label: t("scene.own") }
                ]}
                onChange={(kind) => set(kind === "auto" ? null : palette[owner].fill)}
              />
              {own !== null ? (
                <div className="flex items-center gap-2">
                  <ColorSwatch
                    label={t("color.pick")}
                    value={own}
                    className="size-8"
                    onValueChange={set}
                  />
                  <HexInput label={t("color.hex")} value={own} onChange={set} />
                </div>
              ) : null}
            </div>
          );
        })}
      </FieldGroup>
      <div>
        <SwitchField label={t("scene.motion")} checked={motion} onChange={onMotion} />
        <p className="text-caption text-[color:var(--aqt-fg-dim)]">{t("scene.motionHint")}</p>
      </div>
    </>
  );
}
