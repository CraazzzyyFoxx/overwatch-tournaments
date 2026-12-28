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
import { SettingRow, settingHintId, settingLabelId } from "@/components/kit/SettingRow";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { FormatCard } from "@/lib/tournament/pre-game-rules";
import type { PickBanFirstBanRotation } from "@/types/tournament.types";

const TIMERS = [30, 60, 90, 120, 180];
const NO_TIMER = "none";
const OPENERS: PickBanFirstBanRotation[] = [
  "result_loser_first",
  "result_winner_first",
  "alternate",
  "fixed",
  "result_loser_choice"
];

/** "90 seconds", "2 minutes": how a turn's limit reads in the form and in the rules in words. */
export function useTimerLabel(): (seconds: number) => string {
  const t = useTranslations("pickBan.admin.timer");
  return (seconds) =>
    seconds > 60 && seconds % 60 === 0
      ? t("minutes", { count: seconds / 60 })
      : t("seconds", { count: seconds });
}

export function TimerRow({
  value,
  hint,
  onChange
}: Readonly<{ value: number | null; hint?: string; onChange: (value: number | null) => void }>) {
  const t = useTranslations("pickBan.admin.timer");
  const label = useTimerLabel();
  const id = useId();
  // A limit saved with another value stays choosable instead of reading as an empty select.
  const options =
    value == null || TIMERS.includes(value) ? TIMERS : [...TIMERS, value].sort((a, b) => a - b);
  return (
    <SettingRow htmlFor={id} label={t("label")} hint={hint}>
      <Select
        value={value == null ? NO_TIMER : String(value)}
        onValueChange={(next) => onChange(next === NO_TIMER ? null : Number(next))}
      >
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((seconds) => (
            <SelectItem key={seconds} value={String(seconds)}>
              {label(seconds)}
            </SelectItem>
          ))}
          <SelectItem value={NO_TIMER}>{t("none")}</SelectItem>
        </SelectContent>
      </Select>
    </SettingRow>
  );
}

export function OpenerRow({
  label,
  value,
  firstMap = true,
  onChange
}: Readonly<{
  label: string;
  value: PickBanFirstBanRotation;
  /** Whether map 1 has a turn to open at all. */
  firstMap?: boolean;
  onChange: (value: PickBanFirstBanRotation) => void;
}>) {
  const t = useTranslations("pickBan.admin.opener");
  const id = useId();
  return (
    <SettingRow htmlFor={id} label={label} hint={firstMap ? t("hint") : undefined}>
      <Select value={value} onValueChange={(next) => onChange(next as PickBanFirstBanRotation)}>
        <SelectTrigger id={id}>
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {OPENERS.map((opener) => (
            <SelectItem key={opener} value={opener}>
              {t(`value.${opener}`)}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingRow>
  );
}

export function SwitchRow({
  label,
  hint,
  checked,
  onChange
}: Readonly<{
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
}>) {
  const id = useId();
  return (
    <SettingRow htmlFor={id} label={label} hint={hint}>
      <Switch
        id={id}
        checked={checked}
        onCheckedChange={onChange}
        aria-describedby={hint ? settingHintId(id) : undefined}
      />
    </SettingRow>
  );
}

/** A small whole number picked in one press. */
export function CountRow({
  label,
  hint,
  value,
  max,
  onChange
}: Readonly<{
  label: string;
  hint?: string;
  value: number;
  max: number;
  onChange: (value: number) => void;
}>) {
  const id = useId();
  const options = Array.from({ length: Math.max(max, value) }, (_, index) => index + 1);
  return (
    <SettingRow htmlFor={id} label={label} hint={hint}>
      <ToggleGroup
        id={id}
        size="sm"
        aria-labelledby={settingLabelId(id)}
        value={String(value)}
        onValueChange={(next) => onChange(Number(next))}
      >
        {options.map((option) => (
          <ToggleGroupItem key={option} value={String(option)}>
            {option}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
    </SettingRow>
  );
}

export const cardKey = (card: FormatCard<string>) => card.preset?.id ?? card.format;

/** The formats as cards: the whole card is the choice, a sentence says how it is played. */
export function FormatCards<Format extends string>({
  label,
  cards,
  chosen,
  titleOf,
  textOf,
  onChoose
}: Readonly<{
  label: string;
  cards: readonly FormatCard<Format>[];
  chosen: FormatCard<Format> | undefined;
  titleOf: (card: FormatCard<Format>) => string;
  textOf: (card: FormatCard<Format>) => string;
  onChoose: (card: FormatCard<Format>) => void;
}>) {
  return (
    <RadioGroup
      aria-label={label}
      value={chosen == null ? "" : cardKey(chosen)}
      onValueChange={(key) => {
        const card = cards.find((one) => cardKey(one) === key);
        if (card != null) onChoose(card);
      }}
      className="grid-cols-1 gap-2 pb-4 last:pb-0 @md:grid-cols-2"
    >
      {cards.map((card) => (
        <RadioGroupItem key={cardKey(card)} value={cardKey(card)} variant="card">
          <span className="block font-semibold text-[color:var(--aqt-fg)]">{titleOf(card)}</span>
          <span className="mt-0.5 block text-caption text-[color:var(--aqt-fg-muted)]">
            {textOf(card)}
          </span>
        </RadioGroupItem>
      ))}
    </RadioGroup>
  );
}

/** Beside an exception's section title: whether it plays its own rules, and the way back to the common ones. */
export function FollowCommon({ own, onReset }: Readonly<{ own: boolean; onReset: () => void }>) {
  const t = useTranslations("pickBan.admin.scope");
  return own ? (
    <Button type="button" variant="ghost" size="sm" onClick={onReset}>
      {t("useCommon")}
    </Button>
  ) : (
    <span className="text-caption text-[color:var(--aqt-fg-dim)]">{t("asCommon")}</span>
  );
}
