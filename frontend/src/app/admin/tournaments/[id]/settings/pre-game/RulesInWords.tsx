"use client";

import { useTranslations } from "next-intl";
import { ChevronDown, Copy } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { triggerChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import { CHARACTER_PICK_BAN_KIND } from "@/components/pick-ban/pick-ban-model";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { useRoleCodeName } from "@/hooks/useRoleName";
import { actorsMessageKey } from "@/lib/tournament/pick-ban-config";
import type { HeroRules, MapRules, RulesCore } from "@/lib/tournament/pre-game-rules";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import type { PickBanFirstBanRotation, PickBanKind } from "@/types/tournament.types";

import type { CatalogueItem } from "./ItemToggles";
import { useTimerLabel } from "./rule-fields";
import { describeCondition } from "./rules/describeCondition";

/** One round's maps as the announcement lists them. */
export interface AnnouncedRound {
  name: string;
  /** Map names of every cell of the series. */
  maps: string[][];
}

/** The rules some rounds share. */
export interface AnnouncedRules {
  /** The stage or the round they are an exception for; null for the common ones. */
  name: string | null;
  /** The round on screen plays by them. */
  shown: boolean;
  maps: MapRules | null;
  heroes: HeroRules | null;
  /** The shared list's names; empty when maps are set round by round. */
  pool: string[];
  rounds: AnnouncedRound[];
}

/** The rules as an organizer would write them for the players: one round's on screen, everybody's to paste. */
export function RulesInWords({
  rules,
  mapItems,
  heroItems
}: Readonly<{
  rules: readonly AnnouncedRules[];
  mapItems: readonly CatalogueItem[];
  heroItems: readonly CatalogueItem[];
}>) {
  const t = useTranslations("pickBan.admin.words");
  const tRules = useTranslations("pickBan.rules");
  const timerLabel = useTimerLabel();
  const roleName = useRoleCodeName();

  /** Named heroes by role: "Tank: D.Va, Winston. Support: Ana." */
  function named(ids: readonly number[]): string {
    const roles = new Map<string, string[]>();
    for (const { id, name, group } of heroItems) {
      if (ids.includes(id)) roles.set(group ?? "", [...(roles.get(group ?? "") ?? []), name]);
    }
    return [...roles]
      .map(([role, names]) => `${role ? `${roleName(role)}: ` : ""}${names.join(", ")}.`)
      .join(" ");
  }
  const timer = (seconds: number | null) =>
    seconds == null ? t("noTimer") : t("timer", { time: timerLabel(seconds) });
  const opener = (value: PickBanFirstBanRotation) => t("opener", { opener: value });
  /** Hand-made rules turn by turn: "Map 1: first team: ban, second team: ban". */
  const ownOrder = (own: RulesCore, kind: PickBanKind, catalogue: readonly CatalogueItem[]) =>
    own.ruleset.phases
      .map((phase) => {
        const turns = phase.steps.map((step) =>
          t("turn", {
            actor: actorsMessageKey(step.actors),
            action: tRules(`action.${step.action}`).toLowerCase(),
            count: step.count
          })
        );
        const when = describeCondition(phase.when, tRules, "round", kind, [...catalogue]);
        if (phase.generator != null)
          return `${when}: ${tRules(`lane.generator.${phase.generator}`)}`;
        if (phase.playable == null) return `${when}: ${turns.join(", ")}.`;
        const only = `${t("heroes.only")} ${named(phase.playable)}`;
        return `${when}: ${turns.length > 0 ? turns.join(", ") : t("heroes.noBans")}. ${only}`;
      })
      .join("\n");

  function mapWords(rules: MapRules): string[] {
    switch (rules.format) {
      case "none":
        return [t("maps.none")];
      case "rounds":
        return [
          t("maps.rounds"),
          opener(rules.opener),
          ...(rules.noReturn ? [t("maps.noReturn")] : []),
          timer(rules.timer)
        ];
      case "loser":
        return [
          t("maps.loser", { start: rules.start }),
          ...(rules.newMode ? [t("maps.newMode")] : []),
          timer(rules.timer)
        ];
      case "list":
        return [t("maps.list"), timer(rules.timer)];
      case "own":
        return [
          ...(rules.own == null ? [] : [ownOrder(rules.own, "map", mapItems)]),
          ...(rules.own?.mode === "pool" ? [] : [opener(rules.opener)]),
          timer(rules.timer)
        ];
    }
  }

  function heroWords(rules: HeroRules): string[] {
    const count = rules.bans;
    const opensWith = rules.firstMap?.from === null ? "named" : "bans";
    const shared = [
      ...(rules.roleLimit ? [t(count > 1 ? "heroes.oneOfRole" : "heroes.otherRole")] : []),
      ...(rules.noRepeat ? [t("heroes.noRepeat")] : [])
    ];
    const firstMap =
      rules.firstMap == null
        ? []
        : [
            t("heroes.firstMap", { from: rules.firstMap.from ?? 0 }),
            t("heroes.only"),
            named(rules.firstMap.heroes)
          ];
    switch (rules.format) {
      case "none":
        return [t("heroes.none")];
      case "turns":
      case "protect":
        return [
          t(`heroes.${rules.format}`, { count, firstMap: opensWith }),
          opensWith === "named"
            ? t("heroes.openerLater", { opener: rules.opener })
            : opener(rules.opener),
          ...shared,
          ...firstMap,
          timer(rules.timer)
        ];
      case "blind":
        return [
          t("heroes.blind", { count, firstMap: opensWith }),
          ...shared,
          ...firstMap,
          timer(rules.timer)
        ];
      case "anti":
        return [
          t("heroes.anti", { firstMap: opensWith }),
          ...(rules.freshBans ? [t("heroes.freshBans")] : []),
          ...firstMap,
          timer(rules.timer)
        ];
      case "own":
        return [
          ...(rules.own == null ? [] : [ownOrder(rules.own, CHARACTER_PICK_BAN_KIND, heroItems)]),
          opener(rules.opener),
          timer(rules.timer)
        ];
    }
  }

  const paragraphsOf = ({ maps, heroes }: AnnouncedRules) => [
    ...(maps == null ? [] : [{ title: t("maps.title"), lines: mapWords(maps) }]),
    ...(heroes == null ? [] : [{ title: t("heroes.title"), lines: heroWords(heroes) }])
  ];
  const paragraphs = rules.filter((one) => one.shown).flatMap(paragraphsOf);
  if (paragraphs.length === 0) return null;

  async function copy() {
    const announced = rules.flatMap((one) => [
      ...(rules.length > 1 ? [`## ${one.name ?? t("common")}`] : []),
      ...paragraphsOf(one).map(({ title, lines }) => `**${title}**\n${lines.join(" ")}`),
      ...(one.pool.length > 0 ? [`**${t("pool")}**\n${one.pool.join(", ")}`] : []),
      ...one.rounds.map(
        ({ name, maps }) =>
          `**${name}**\n${maps.map((names, index) => `${index + 1}. ${names.join(" / ")}`).join("\n")}`
      )
    ]);
    try {
      await navigator.clipboard.writeText(announced.join("\n\n"));
      notify.success(t("copied"));
    } catch {
      notify.error(t("copyFailed"));
    }
  }

  return (
    <Collapsible className="border-t border-border/60 px-5 py-2">
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" size="sm" className="group/trigger -mx-2">
          {t("title")}
          <ChevronDown aria-hidden className={triggerChevronClass} />
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent>
        <div className="flex flex-col gap-3 pb-2 pt-1">
          {paragraphs.map(({ title, lines }) => (
            <div key={title}>
              <h3 className="text-body font-semibold text-[color:var(--aqt-fg)]">{title}</h3>
              <p className="mt-0.5 whitespace-pre-line text-body text-[color:var(--aqt-fg-muted)]">
                {lines.join(" ")}
              </p>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="self-start"
            onClick={() => void copy()}
          >
            <Copy aria-hidden />
            {t("copy")}
          </Button>
        </div>
      </CollapsibleContent>
    </Collapsible>
  );
}
