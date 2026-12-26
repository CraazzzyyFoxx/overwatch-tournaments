"use client";

import { useTranslations } from "next-intl";

import { createLayer } from "@/lib/cast/layer-factory";
import type { CastPalette } from "@/lib/cast/palette";
import type { CastCastersLayer, CastRosterLayer, CastTeamsLayer } from "@/types/cast.types";
import { PartRow } from "./BracketProperties";
import { ColorField, FieldRow, NumberField, SelectField, SwitchField } from "./fields";

type FieldsOf<L> = Readonly<{ layer: L; palette: CastPalette; onChange: (patch: Partial<Omit<L, "type">>) => void }>;

/** What a plate under a name starts from when it is switched on again. */
const ROW = createLayer("teams", { id: "row" }).row;

/** A team's players: a list with their heroes, or a portrait for each. */
export function RosterFields({ layer, palette, onChange }: FieldsOf<CastRosterLayer>) {
  const t = useTranslations("cast.editor");
  const portraits = layer.look !== "rows";
  return (
    <>
      <SelectField
        label={t("props.look")}
        value={layer.look}
        options={(["rows", "tiles", "slants"] as const).map((value) => ({ value, label: t(`rosterLook.${value}`) }))}
        onChange={(look) => onChange({ look })}
      />
      <div className="flex flex-col">
        <SwitchField
          label={t("props.showRole")}
          checked={layer.show_role}
          onChange={(show_role) => onChange({ show_role })}
        />
        {portraits ? (
          <SwitchField label={t("props.gray")} checked={layer.gray} onChange={(gray) => onChange({ gray })} />
        ) : (
          <>
            <SwitchField
              label={t("props.showRank")}
              checked={layer.show_rank}
              onChange={(show_rank) => onChange({ show_rank })}
            />
            <SwitchField
              label={t("props.showHeroes")}
              checked={layer.show_heroes}
              onChange={(show_heroes) => onChange({ show_heroes })}
            />
          </>
        )}
      </div>
      {portraits ? (
        <NumberField label={t("props.gap")} value={layer.gap} min={-200} max={200} onChange={(gap) => onChange({ gap })} />
      ) : null}
      {layer.look === "tiles" ? (
        <PartRow
          label={t("props.nameRow")}
          value={layer.row}
          initial={ROW}
          palette={palette}
          onChange={(row) => onChange({ row })}
        />
      ) : null}
      <FieldRow label={t("props.captain")}>
        <ColorField
          compact
          label={t("props.captain")}
          value={layer.captain_color}
          palette={palette}
          onChange={(captain_color) => onChange({ captain_color })}
        />
      </FieldRow>
    </>
  );
}

export function CastersFields({ layer, palette, onChange }: FieldsOf<CastCastersLayer>) {
  const t = useTranslations("cast.editor");
  return (
    <>
      <SelectField
        label={t("props.look")}
        value={layer.look}
        options={(["frames", "print", "slants"] as const).map((value) => ({ value, label: t(`castersLook.${value}`) }))}
        onChange={(look) => onChange({ look })}
      />
      <NumberField label={t("props.gap")} value={layer.gap} min={-200} max={400} onChange={(gap) => onChange({ gap })} />
      <PartRow
        label={t("props.nameRow")}
        value={layer.row}
        initial={ROW}
        palette={palette}
        onChange={(row) => onChange({ row })}
      />
    </>
  );
}

export function TeamsFields({ layer, palette, onChange }: FieldsOf<CastTeamsLayer>) {
  const t = useTranslations("cast.editor");
  return (
    <>
      <SelectField
        label={t("props.look")}
        value={layer.look}
        options={(["cards", "list", "flags", "ticker"] as const).map((value) => ({
          value,
          label: t(`teamsLook.${value}`)
        }))}
        onChange={(look) => onChange({ look })}
      />
      {/* The names alone run in a line: no players, no plates, and a space of their own between them. */}
      {layer.look === "ticker" ? null : (
        <>
          <NumberField
            label={t("props.gap")}
            value={layer.gap}
            min={-200}
            max={400}
            onChange={(gap) => onChange({ gap })}
          />
          <PartRow
            label={t(`teamsRow.${layer.look}`)}
            value={layer.row}
            initial={ROW}
            palette={palette}
            onChange={(row) => onChange({ row })}
          />
          <FieldRow label={t("props.players")}>
            <ColorField
              compact
              label={t("props.players")}
              value={layer.row_color}
              palette={palette}
              onChange={(row_color) => onChange({ row_color })}
            />
          </FieldRow>
        </>
      )}
    </>
  );
}
