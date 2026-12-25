"use client";

import { useMemo, useRef } from "react";
import { useTranslations } from "next-intl";

import { CHARACTER_PICK_BAN_KIND } from "@/components/pick-ban/pick-ban-model";
import { SettingGroup, SettingRow } from "@/components/kit/SettingRow";
import { hasNoRepeatBans, setNoRepeatBans } from "@/lib/tournament/pick-ban-config";
import {
  MAX_ROLE_LIMITED_BANS,
  chosenCard,
  heroFormatCards,
  ownFromHero,
  startHeroRules,
  type FormatCard,
  type HeroFormat,
  type HeroRules
} from "@/lib/tournament/pre-game-rules";
import type { PickBanPreset, PickBanRound, PickBanRuleset } from "@/types/tournament.types";

import { FirstMapRows } from "./FirstMapRows";
import type { CatalogueItem } from "./ItemToggles";
import { ItemsDialog } from "./ItemsDialog";
import {
  CountRow,
  FollowCommon,
  FormatCards,
  OpenerRow,
  SwitchRow,
  TimerRow,
  cardKey
} from "./rule-fields";
import { OwnOrderEditor } from "./rules/OwnOrderEditor";
import { useRulesetValidation } from "./rules/useRulesetValidation";
import type { TournamentRounds } from "./useTournamentRounds";

/** Bans per team worth a button: more in turns than this and the phase outlasts the map. */
const MAX_TURN_BANS = 3;
const MAX_BLIND_BANS = 5;

export function HeroRulesSection({
  tournamentId,
  discipline,
  scope,
  rules,
  rounds,
  layout,
  follow,
  presets,
  catalogue,
  teamSize,
  onChange
}: Readonly<{
  tournamentId: number;
  discipline: string;
  scope: string;
  rules: HeroRules | null;
  /** The rounds that play by them. */
  rounds: readonly PickBanRound[];
  layout: TournamentRounds;
  follow: { own: boolean; onReset: () => void } | null;
  presets: readonly PickBanPreset[];
  catalogue: readonly CatalogueItem[];
  teamSize: number;
  onChange: (rules: HeroRules) => void;
}>) {
  const t = useTranslations("pickBan.admin.heroes");
  const tPreset = useTranslations("pickBan.rules.preset");
  const left = useRef(new Map<string, HeroRules>());

  const cards = useMemo(() => heroFormatCards(presets), [presets]);
  const chosen = rules == null ? undefined : chosenCard(cards, rules, CHARACTER_PICK_BAN_KIND);
  const hasRoles = catalogue.some((item) => item.group != null);

  function choose(card: FormatCard<HeroFormat>) {
    if (rules != null && chosen != null) left.current.set(`${scope}/${cardKey(chosen)}`, rules);
    const before = left.current.get(`${scope}/${cardKey(card)}`);
    if (before != null) onChange(before);
    else if (card.format === "own" && card.preset == null) {
      onChange(
        ownFromHero(rules ?? startHeroRules({ format: "none", preset: null }, presets, teamSize))
      );
    } else
      onChange({
        ...startHeroRules(card, presets, teamSize),
        firstMap: rules?.firstMap ?? null,
        items: rules?.items?.length ? rules.items : null
      });
  }

  const inTurns = rules?.format === "turns" || rules?.format === "protect";
  return (
    <SettingGroup
      id="bans"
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
        <OwnHeroOrder
          tournamentId={tournamentId}
          discipline={discipline}
          rules={rules}
          own={rules.own}
          catalogue={catalogue}
          onChange={onChange}
        />
      ) : null}
      {rules != null && (inTurns || rules.format === "blind") ? (
        <CountRow
          label={t("bans")}
          hint={t("bansHint")}
          value={rules.bans}
          max={inTurns ? MAX_TURN_BANS : MAX_BLIND_BANS}
          onChange={(bans) =>
            onChange({
              ...rules,
              bans,
              // The switch below means another rule for a single ban, and no rule past three.
              roleLimit:
                rules.roleLimit &&
                (bans === 1) === (rules.bans === 1) &&
                bans <= MAX_ROLE_LIMITED_BANS
            })
          }
        />
      ) : null}
      {rules != null && hasRoles && inTurns && rules.bans === 1 ? (
        <SwitchRow
          label={t("otherRole")}
          hint={t("otherRoleHint")}
          checked={rules.roleLimit}
          onChange={(roleLimit) => onChange({ ...rules, roleLimit })}
        />
      ) : null}
      {rules != null &&
      hasRoles &&
      (inTurns || rules.format === "blind") &&
      rules.bans > 1 &&
      rules.bans <= MAX_ROLE_LIMITED_BANS ? (
        <SwitchRow
          label={t("oneOfRole")}
          checked={rules.roleLimit}
          onChange={(roleLimit) => onChange({ ...rules, roleLimit })}
        />
      ) : null}
      {rules != null && (inTurns || rules.format === "blind") ? (
        <SwitchRow
          label={t("noRepeat")}
          hint={t("noRepeatHint")}
          checked={rules.noRepeat}
          onChange={(noRepeat) => onChange({ ...rules, noRepeat })}
        />
      ) : null}
      {rules?.format === "anti" ? (
        <SwitchRow
          label={t("freshBans")}
          hint={t("freshBansHint")}
          checked={rules.freshBans}
          onChange={(freshBans) => onChange({ ...rules, freshBans })}
        />
      ) : null}
      {rules != null && rules.format !== "own" && rules.format !== "none" ? (
        <FirstMapRows
          value={rules.firstMap}
          rounds={rounds}
          layout={layout}
          catalogue={catalogue}
          onChange={(firstMap) => onChange({ ...rules, firstMap })}
        />
      ) : null}
      {rules != null && (inTurns || rules.format === "own") ? (
        <OpenerRow
          label={t("opener")}
          value={rules.opener}
          firstMap={rules.format === "own" || rules.firstMap?.from !== null}
          onChange={(opener) => onChange({ ...rules, opener })}
        />
      ) : null}
      {rules != null && rules.format !== "none" ? (
        <>
          <TimerRow
            value={rules.timer}
            hint={rules.format === "anti" ? t("antiTimerHint", { count: teamSize }) : undefined}
            onChange={(timer) => onChange({ ...rules, timer })}
          />
          {rules.slots == null ? (
            <HeroPoolRow
              items={rules.items}
              catalogue={catalogue}
              onChange={(items) => onChange({ ...rules, items })}
            />
          ) : null}
        </>
      ) : null}
    </SettingGroup>
  );
}

function OwnHeroOrder({
  tournamentId,
  discipline,
  rules,
  own,
  catalogue,
  onChange
}: Readonly<{
  tournamentId: number;
  discipline: string;
  rules: HeroRules;
  own: NonNullable<HeroRules["own"]>;
  catalogue: readonly CatalogueItem[];
  onChange: (rules: HeroRules) => void;
}>) {
  const t = useTranslations("pickBan.admin.heroes");
  const { mode } = own;
  // The clock is a row of the form, and part of the document the editor copies and pastes.
  const ruleset = useMemo(
    () => ({ ...own.ruleset, timer_seconds: rules.timer }),
    [own.ruleset, rules.timer]
  );
  const { issues } = useRulesetValidation({
    tournamentId,
    kind: CHARACTER_PICK_BAN_KIND,
    mode,
    ruleset
  });
  const change = (next: PickBanRuleset) =>
    onChange({ ...rules, timer: next.timer_seconds, own: { ...own, ruleset: next } });
  return (
    <>
      <div className="py-4">
        <OwnOrderEditor
          kind={CHARACTER_PICK_BAN_KIND}
          mode={mode}
          discipline={discipline}
          ruleset={ruleset}
          onChange={change}
          issues={issues}
          catalogue={[...catalogue]}
        />
      </div>
      {ruleset.phases.some((lane) => lane.steps.some((move) => move.action === "ban")) ? (
        <SwitchRow
          label={t("noRepeat")}
          hint={t("noRepeatHint")}
          checked={hasNoRepeatBans(ruleset)}
          onChange={(on) => change(setNoRepeatBans(ruleset, on))}
        />
      ) : null}
    </>
  );
}

/** Which heroes can be banned: everyone unless the organizer leaves some out. */
function HeroPoolRow({
  items,
  catalogue,
  onChange
}: Readonly<{
  items: number[] | null;
  catalogue: readonly CatalogueItem[];
  onChange: (items: number[] | null) => void;
}>) {
  const t = useTranslations("pickBan.admin.heroes.pool");
  const everyone = catalogue.map((hero) => hero.id);

  return (
    <SettingRow
      label={t("label")}
      hint={
        items == null
          ? t("all", { count: everyone.length })
          : t("some", { count: items.length, total: everyone.length })
      }
    >
      <ItemsDialog
        kind={CHARACTER_PICK_BAN_KIND}
        items={catalogue}
        chosen={items ?? everyone}
        label={t("edit")}
        title={t("title")}
        description={t("description")}
        // Everyone is no list of its own: a save writes out the heroes of the day.
        onApply={(left) => onChange(left.length < everyone.length ? left : null)}
      />
    </SettingRow>
  );
}
