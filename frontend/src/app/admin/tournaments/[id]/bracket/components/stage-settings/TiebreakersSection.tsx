"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, ChevronUp } from "lucide-react";

import { SettingRow } from "@/components/kit/SettingRow";
import { eyebrowClass } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Checkbox } from "@craazzzyyfoxx/admin-kit/ui/checkbox";
import { NumberInput } from "@/components/ui/number-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { tiebreakersForStageType } from "@/lib/tournament/tiebreakers";
import { useTiebreakerLabel } from "@/lib/tournament/useTiebreakerLabel";

import {
  FFA_RANKING_PRESETS,
  FFA_STAGE_TYPES,
  GROUP_STAGE_TYPES,
  RANKING_PRESETS,
  tiebreakOrderForPreset
} from "@/lib/bracket/projection";
import type { SectionProps } from "./types";
import { ScoringPart } from "./ScoringSection";

/** What the engine pays for a result where the stage sets no points (`shared/domain/stage_ranking.py` `_scoring`). */
const DEFAULT_POINTS = { win: 1, draw: 0.5, loss: 0 } as const;

export function TiebreakersSection({ form, onChange }: SectionProps) {
  const t = useTranslations("adminBracket.settings");
  const tRoot = useTranslations("adminBracket");
  const labelFor = useTiebreakerLabel(form.ffaColumns);
  const ids = useId();
  // Which metrics the engine can compute here at all: a lobby has no opponent
  // pairing (no head-to-head, no Buchholz), a duel has no placement or score.
  const catalogue = tiebreakersForStageType(form.stageType, form.ffaColumns);
  const isGroups = GROUP_STAGE_TYPES.includes(form.stageType);

  // `points` is not a tiebreaker an organizer chooses: it is the ranking metric
  // every other step only separates ties on. The engine normalizes every saved
  // order the same way — `points` forced first, unknown or duplicated metrics
  // dropped — so it is not offered here as a movable or removable step.
  // Everything after it is free to reorder, and free to switch off: a metric
  // that is absent from `tiebreak_order` is simply not evaluated.
  const active = form.tiebreakOrder;
  const inactive = catalogue.filter((metric) => !form.tiebreakOrder.includes(metric.id));

  const isPinned = (index: number) => active[index] === "points";

  const moveMetric = (index: number, delta: -1 | 1) => {
    const next = [...active];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    if (isPinned(index) || isPinned(target)) return;
    [next[index], next[target]] = [next[target], next[index]];
    onChange({ tiebreakOrder: next });
  };

  const enableMetric = (metricId: string) => {
    const next = [...active];
    const after =
      metricId === "progressive_score"
        ? active.findLastIndex((id) => id === "buchholz" || id === "median_buchholz")
        : -1;
    next.splice(after < 0 ? next.length : after + 1, 0, metricId);
    onChange({ tiebreakOrder: next });
  };

  return (
    <>
      {/* Points for beating an opponent. An FFA lobby has none to beat: its
          points come from the place and the score of each game. */}
      {isGroups ? (
        <ScoringPart title={tRoot("editor.points")} description={t("pointsHelp")}>
          <SettingRow htmlFor={`${ids}-win`} label={t("winOverride")}>
            <NumberInput
              id={`${ids}-win`}
              size="sm"
              className="w-24"
              placeholder={String(DEFAULT_POINTS.win)}
              value={form.scoringWin === "" ? null : Number(form.scoringWin)}
              onValueChange={(next) => onChange({ scoringWin: next == null ? "" : String(next) })}
            />
          </SettingRow>
          <SettingRow htmlFor={`${ids}-draw`} label={t("drawOverride")}>
            <NumberInput
              id={`${ids}-draw`}
              size="sm"
              className="w-24"
              placeholder={String(DEFAULT_POINTS.draw)}
              value={form.scoringDraw === "" ? null : Number(form.scoringDraw)}
              onValueChange={(next) => onChange({ scoringDraw: next == null ? "" : String(next) })}
            />
          </SettingRow>
          <SettingRow htmlFor={`${ids}-loss`} label={t("lossOverride")}>
            <NumberInput
              id={`${ids}-loss`}
              size="sm"
              className="w-24"
              placeholder={String(DEFAULT_POINTS.loss)}
              value={form.scoringLoss === "" ? null : Number(form.scoringLoss)}
              onValueChange={(next) => onChange({ scoringLoss: next == null ? "" : String(next) })}
            />
          </SettingRow>
          {form.stageType === "swiss" ? (
            <SettingRow htmlFor={`${ids}-bye`} label={t("byePoints")}>
              <NumberInput
                id={`${ids}-bye`}
                size="sm"
                className="w-24"
                placeholder={String(form.scoringWin || DEFAULT_POINTS.win)}
                value={form.swissByePoints === "" ? null : Number(form.swissByePoints)}
                onValueChange={(next) =>
                  onChange({ swissByePoints: next == null ? "" : String(next) })
                }
              />
            </SettingRow>
          ) : null}
        </ScoringPart>
      ) : null}

      <ScoringPart title={tRoot("editor.tiebreakers")}>
        <SettingRow htmlFor={`${ids}-preset`} label={t("standingsPreset")}>
          <Select
            value={form.rankingPreset}
            onValueChange={(value) =>
              onChange({
                rankingPreset: value,
                tiebreakOrder: tiebreakOrderForPreset(value, form.stageType, form.ffaColumns)
              })
            }
          >
            <SelectTrigger id={`${ids}-preset`}>
              <SelectValue placeholder={tRoot("labels.rankingPresets.default")} />
            </SelectTrigger>
            <SelectContent>
              {(FFA_STAGE_TYPES.includes(form.stageType)
                ? FFA_RANKING_PRESETS
                : RANKING_PRESETS
              ).map((preset) => (
                <SelectItem key={preset.value} value={preset.value}>
                  {tRoot(`labels.rankingPresets.${preset.labelKey}` as never)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>

        <SettingRow
          label={t("tiebreakOrder")}
          hint={form.stageType === "swiss" ? t("progressiveHelp") : undefined}
          stacked
        >
          <div className="flex w-full min-w-0 flex-col gap-2">
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto self-end p-0 text-primary"
              onClick={() =>
                onChange({
                  tiebreakOrder: tiebreakOrderForPreset(
                    form.rankingPreset,
                    form.stageType,
                    form.ffaColumns
                  )
                })
              }
            >
              {t("resetDefaults")}
            </Button>
            <ol className="flex flex-col divide-y divide-border rounded-lg border border-border">
              {active.map((metricId, index) => {
                const metricLabel = labelFor(metricId);
                const isRankingMetric = metricId === "points";
                return (
                  <li
                    key={metricId}
                    className="flex items-center justify-between gap-2 px-3 py-1.5 text-xs"
                  >
                    <span className="flex items-center gap-2 font-medium text-muted-foreground">
                      <Checkbox
                        checked
                        disabled={isRankingMetric}
                        aria-label={t("useMetric", { metric: metricLabel })}
                        onCheckedChange={() =>
                          onChange({ tiebreakOrder: active.filter((id) => id !== metricId) })
                        }
                      />
                      <span className="tabular-nums">{index + 1}.</span>
                      <span className="text-foreground">{metricLabel}</span>
                      {isRankingMetric ? (
                        <span className={eyebrowClass("muted")}>{t("rankingMetric")}</span>
                      ) : null}
                    </span>
                    <span className="flex items-center gap-0.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-6 text-muted-foreground hover:text-foreground"
                        aria-label={t("moveUp", { metric: metricLabel })}
                        disabled={index === 0 || isPinned(index) || isPinned(index - 1)}
                        onClick={() => moveMetric(index, -1)}
                      >
                        <ChevronUp className="size-3.5" aria-hidden />
                      </Button>
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon"
                        className="size-6 text-muted-foreground hover:text-foreground"
                        aria-label={t("moveDown", { metric: metricLabel })}
                        disabled={
                          index === active.length - 1 || isPinned(index) || isPinned(index + 1)
                        }
                        onClick={() => moveMetric(index, 1)}
                      >
                        <ChevronDown className="size-3.5" aria-hidden />
                      </Button>
                    </span>
                  </li>
                );
              })}
            </ol>
            {inactive.length > 0 ? (
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 rounded-lg border border-dashed border-border px-3 py-2">
                <span className={eyebrowClass("muted")}>{t("notEvaluated")}</span>
                {inactive.map(({ id }) => {
                  const metricLabel = labelFor(id);
                  return (
                    <span key={id} className="flex items-center gap-2 text-xs opacity-70">
                      <Checkbox
                        checked={false}
                        aria-label={t("useMetric", { metric: metricLabel })}
                        onCheckedChange={() => enableMetric(id)}
                      />
                      <span className="text-muted-foreground">{metricLabel}</span>
                    </span>
                  );
                })}
              </div>
            ) : null}
          </div>
        </SettingRow>
      </ScoringPart>
    </>
  );
}
