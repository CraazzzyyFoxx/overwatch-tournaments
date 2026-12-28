"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { SettingRow } from "@/components/kit/SettingRow";
import { CHARACTER_PICK_BAN_KIND } from "@/components/pick-ban/pick-ban-model";
import { roundScope } from "@/lib/tournament/pre-game-plan";
import type { FirstMap } from "@/lib/tournament/pre-game-rules";
import type { PickBanRound } from "@/types/tournament.types";

import type { CatalogueItem } from "./ItemToggles";
import { ItemsDialog } from "./ItemsDialog";
import type { TournamentRounds } from "./useTournamentRounds";

const EVERY_MATCH = "all";

/** Map 1 with named heroes instead of bans: which heroes, and in which matches. */
export function FirstMapRows({
  value,
  rounds,
  layout,
  catalogue,
  onChange
}: Readonly<{
  /** null = map 1 has bans. */
  value: FirstMap | null;
  /** The rounds that play by these rules. */
  rounds: readonly PickBanRound[];
  layout: TournamentRounds;
  catalogue: readonly CatalogueItem[];
  onChange: (value: FirstMap | null) => void;
}>) {
  const t = useTranslations("pickBan.admin.heroes.firstMap");
  const id = useId();
  const shortest = Math.min(...rounds.map((one) => one.best_of));
  // "From the shortest one" is every match, so it is offered only where it is already chosen.
  const lengths = [
    ...new Set([
      ...rounds.map((one) => one.best_of).filter((length) => length > shortest),
      ...(value?.from == null ? [] : [value.from])
    ])
  ].sort((left, right) => left - right);

  /** The rounds the rule reaches, by stage: a length set elsewhere moves them without a word here. */
  function covered(from: number): string {
    const stages = layout.stages.flatMap(({ stage, rounds: all }) => {
      const hit = rounds.filter((one) => one.stage_id === stage.id && one.best_of >= from);
      if (hit.length === 0) return [];
      const names =
        hit.length === all.length
          ? t("allRounds")
          : hit.map((one) => layout.roundName(roundScope(one))).join(", ");
      return [`${stage.name}: ${names}.`];
    });
    return stages.length > 0 ? stages.join(" ") : t("noRounds");
  }

  return (
    <>
      <SettingRow
        label={t("label")}
        hint={
          value == null
            ? t("off")
            : t("on", { count: value.heroes.length, total: catalogue.length })
        }
      >
        <div className="flex flex-wrap gap-2">
          <ItemsDialog
            kind={CHARACTER_PICK_BAN_KIND}
            items={catalogue}
            chosen={value?.heroes ?? []}
            label={t(value == null ? "limit" : "edit")}
            title={t("title")}
            description={t("description")}
            onApply={(heroes) => onChange({ heroes, from: value?.from ?? null })}
          />
          {value == null ? null : (
            <Button type="button" variant="ghost" size="sm" onClick={() => onChange(null)}>
              {t("remove")}
            </Button>
          )}
        </div>
      </SettingRow>
      {value != null && lengths.length > 0 ? (
        <SettingRow htmlFor={id} label={t("where")} hint={covered(value.from ?? 0)}>
          <Select
            value={value.from == null ? EVERY_MATCH : String(value.from)}
            onValueChange={(next) =>
              onChange({ ...value, from: next === EVERY_MATCH ? null : Number(next) })
            }
          >
            <SelectTrigger id={id}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={EVERY_MATCH}>{t("everywhere")}</SelectItem>
              {lengths.map((length) => (
                <SelectItem key={length} value={String(length)}>
                  {t("from", { count: length })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingRow>
      ) : null}
    </>
  );
}
