"use client";

import { useId, useMemo, useRef } from "react";
import { useTranslations } from "next-intl";

import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { SettingGroup, SettingRow } from "@/components/kit/SettingRow";
import type { PlanMap } from "@/lib/tournament/pre-game-plan";
import {
  chosenCard,
  mapFormatCards,
  ownFromMap,
  startMapRules,
  type FormatCard,
  type MapFormat,
  type MapRules
} from "@/lib/tournament/pre-game-rules";
import type { PickBanPreset } from "@/types/tournament.types";

import type { CatalogueItem } from "./ItemToggles";
import { FollowCommon, FormatCards, OpenerRow, SwitchRow, TimerRow, cardKey } from "./rule-fields";
import { OwnOrderEditor } from "./rules/OwnOrderEditor";
import { useRulesetValidation } from "./rules/useRulesetValidation";

const STARTS: MapRules["start"][] = ["pick", "bans", "veto"];

export function MapRulesSection({
  tournamentId,
  discipline,
  scope,
  rules,
  follow,
  presets,
  maps,
  catalogue,
  bestOfs,
  fewestMaps,
  onChange
}: Readonly<{
  tournamentId: number;
  discipline: string;
  /** Which rules are on screen, so a format returned to brings back its own settings. */
  scope: string;
  rules: MapRules | null;
  /** An exception only: whether it has its own rules, and the way back to the common ones. */
  follow: { own: boolean; onReset: () => void } | null;
  presets: readonly PickBanPreset[];
  maps: readonly PlanMap[];
  catalogue: readonly CatalogueItem[];
  bestOfs: readonly number[];
  /** The fewest maps its rounds offer for one map of the series. */
  fewestMaps: number | undefined;
  onChange: (rules: MapRules) => void;
}>) {
  const t = useTranslations("pickBan.admin.maps");
  const tPreset = useTranslations("pickBan.rules.preset");
  const left = useRef(new Map<string, MapRules>());
  const startId = useId();

  const cards = useMemo(() => mapFormatCards(presets), [presets]);
  const chosen = rules == null ? undefined : chosenCard(cards, rules, "map");
  const hasModes = maps.some((map) => map.group != null);

  function choose(card: FormatCard<MapFormat>) {
    if (rules != null && chosen != null) left.current.set(`${scope}/${cardKey(chosen)}`, rules);
    const before = left.current.get(`${scope}/${cardKey(card)}`);
    if (before != null) onChange(before);
    else if (card.format === "own" && card.preset == null) {
      onChange(
        ownFromMap(
          rules ?? startMapRules({ format: "none", preset: null }, presets, []),
          bestOfs,
          fewestMaps
        )
      );
    } else {
      const items = rules?.items.length
        ? rules.items
        : card.format === "loser"
          ? maps.map((map) => map.id)
          : [];
      onChange(startMapRules(card, presets, items));
    }
  }

  return (
    <SettingGroup
      id="maps"
      title={t("title")}
      actions={follow == null ? undefined : <FollowCommon {...follow} />}
    >
      <FormatCards
        label={t("title")}
        cards={cards}
        chosen={chosen}
        titleOf={(card) =>
          card.preset == null ? t(`format.${card.format}.title`) : tPreset(card.preset.id as never)
        }
        textOf={(card) => (card.preset == null ? t(`format.${card.format}.text`) : t("presetText"))}
        onChoose={choose}
      />
      {rules?.format === "own" && rules.own != null ? (
        <OwnMapOrder
          tournamentId={tournamentId}
          discipline={discipline}
          rules={rules}
          own={rules.own}
          catalogue={catalogue}
          onChange={onChange}
        />
      ) : null}
      {rules?.format === "loser" ? (
        <SettingRow
          htmlFor={startId}
          label={t("start.label")}
          hint={t("start.hint", { start: rules.start })}
        >
          <Select
            value={rules.start}
            onValueChange={(start) => onChange({ ...rules, start: start as MapRules["start"] })}
          >
            <SelectTrigger id={startId}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {STARTS.map((start) => (
                <SelectItem key={start} value={start}>
                  {t(`start.${start}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
      ) : null}
      {rules?.format === "loser" && (hasModes || rules.newMode) ? (
        <SwitchRow
          label={t("newMode")}
          hint={t("newModeHint")}
          checked={rules.newMode}
          onChange={(newMode) => onChange({ ...rules, newMode })}
        />
      ) : null}
      {rules != null &&
      (rules.format === "rounds" || (rules.format === "own" && rules.own?.mode !== "pool")) ? (
        <OpenerRow
          label={t("opener")}
          value={rules.opener}
          onChange={(opener) => onChange({ ...rules, opener })}
        />
      ) : null}
      {rules?.format === "rounds" ? (
        <SwitchRow
          label={t("noReturn")}
          hint={t("noReturnHint")}
          checked={rules.noReturn}
          onChange={(noReturn) => onChange({ ...rules, noReturn })}
        />
      ) : null}
      {rules != null && rules.format !== "none" ? (
        <TimerRow value={rules.timer} onChange={(timer) => onChange({ ...rules, timer })} />
      ) : null}
    </SettingGroup>
  );
}

function OwnMapOrder({
  tournamentId,
  discipline,
  rules,
  own,
  catalogue,
  onChange
}: Readonly<{
  tournamentId: number;
  discipline: string;
  rules: MapRules;
  own: NonNullable<MapRules["own"]>;
  catalogue: readonly CatalogueItem[];
  onChange: (rules: MapRules) => void;
}>) {
  const { mode } = own;
  // The clock is a row of the form, and part of the document the editor copies and pastes.
  const ruleset = useMemo(
    () => ({ ...own.ruleset, timer_seconds: rules.timer }),
    [own.ruleset, rules.timer]
  );
  const { issues } = useRulesetValidation({ tournamentId, kind: "map", mode, ruleset });
  return (
    <div className="py-4">
      <OwnOrderEditor
        kind="map"
        mode={mode}
        discipline={discipline}
        ruleset={ruleset}
        onChange={(next) =>
          onChange({ ...rules, timer: next.timer_seconds, own: { ...own, ruleset: next } })
        }
        issues={issues}
        catalogue={[...catalogue]}
      />
    </div>
  );
}
