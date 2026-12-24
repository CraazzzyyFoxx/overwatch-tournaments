"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import { ChevronDown, Plus, Trash2 } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { triggerChevronClass } from "@craazzzyyfoxx/admin-kit/ui/chevron";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import { CHARACTER_PICK_BAN_KIND } from "@/components/pick-ban/pick-ban-model";
import { useSideLabel } from "@/components/pick-ban/useSideLabel";
import { Field, FieldContent, FieldDescription, FieldLabel } from "@/components/ui/field";
import { NumberInput } from "@/components/ui/number-input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@craazzzyyfoxx/admin-kit/ui/select";
import { Switch } from "@/components/ui/switch";
import {
  PICK_BAN_ACTORS,
  PICK_BAN_GAME_SIDES,
  actorsMessageKey,
  PICK_BAN_TIMEOUTS,
} from "@/lib/tournament/pick-ban-config";
import type {
  PickBanActors,
  PickBanConstraint,
  PickBanKind,
  PickBanRulesCatalog,
  PickBanRulesetStep,
  PickBanStepAction,
  PickBanTimeoutPolicy,
} from "@/types/tournament.types";

import type { CatalogueItem } from "../ItemToggles";
import { ConditionField } from "./ConditionField";
import { ParamFields } from "./ParamFields";

/** Radix rejects an empty `<SelectItem>` value; "inherit"/"none" are real choices. */
const INHERIT = "__inherit__";
const NONE = "__none__";

export function StepInspector({
  step,
  kind,
  discipline,
  sidesAssigned,
  catalog,
  catalogue,
  disabled: locked,
  onChange,
}: Readonly<{
  step: PickBanRulesetStep;
  kind: PickBanKind;
  discipline: string;
  sidesAssigned: boolean;
  catalog: PickBanRulesCatalog | undefined;
  catalogue: CatalogueItem[];
  disabled?: boolean;
  onChange: (patch: Partial<PickBanRulesetStep>) => void;
}>) {
  const t = useTranslations("pickBan.rules");
  const ids = useId();
  const isBan = step.action === "ban";
  const readOnly = step.action === "assign" || step.member != null || step.captains_only === true;
  const disabled = locked || readOnly;
  const sides = PICK_BAN_GAME_SIDES[discipline] ?? [];
  const sideLabel = useSideLabel();
  const actions: PickBanStepAction[] = ["ban", "protect"];
  // A game drafts characters when one of its own ready rules does.
  const drafts = catalog?.presets.some((preset) => preset.kind === kind
    && preset.ruleset.phases.some((lane) => lane.steps.some((move) => move.action === "pick")));
  if (kind === "map" || drafts) actions.push("pick");
  if (kind === "map") actions.push("decider");
  if (sides.length) actions.push("side_pick");
  const actors = PICK_BAN_ACTORS.filter((actor) =>
    step.action === "decider" ? actor === "system" : actor !== "system" || (!step.blind && !step.target && step.action !== "side_pick"));
  if (sidesAssigned && step.action !== "decider") actors.push(...sides.map((code): PickBanActors => `side:${code}`));
  const advanced = step.blind || step.target != null || (isBan ? step.lifetime !== 1 : step.lifetime != null) || step.min != null
    || step.timer_seconds != null || step.on_timeout != null || step.dispute.enabled || step.dispute.max !== 0
    || Object.keys(step.eligible).length > 0 || step.constraints.length > 0;
  const groups = catalog?.groups?.[kind] ?? [];

  return (
    <div className="flex flex-col gap-4">
      {readOnly && <p className="text-body text-muted-foreground">
        {t("step.mixOnly")}{step.member && ` · ${t(`member.${step.member}`)}`}{step.captains_only && ` · ${t("step.captainsOnly")}`}
      </p>}
      <div className="grid gap-3 sm:grid-cols-3">
        <Field>
          <FieldLabel htmlFor={`${ids}-actors`}>{t("step.actors")}</FieldLabel>
          <Select value={step.actors} disabled={disabled || step.action === "decider"}
            onValueChange={(value) => onChange({ actors: value as PickBanActors })}>
            <SelectTrigger id={`${ids}-actors`}><SelectValue /></SelectTrigger>
            <SelectContent>
              {Array.from(new Set([...actors, step.actors])).map((actor) => (
                <SelectItem key={actor} value={actor} disabled={!actors.includes(actor)}>
                  {actor.startsWith("side:") ? sideLabel(discipline, actor.slice(5)) :
                    actorsMessageKey(actor) === "other" ? actor : t(`actors.${actorsMessageKey(actor)}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {step.actors === "first" && <FieldDescription>{t("step.firstStarts")}</FieldDescription>}
        </Field>
        <Field>
          <FieldLabel htmlFor={`${ids}-action`}>{t("step.action")}</FieldLabel>
          <Select value={step.action} disabled={disabled}
            onValueChange={(value) => {
              const action = value as PickBanStepAction;
              onChange({
                action, lifetime: action === "ban" ? 1 : null,
                ...((action === "decider" || action === "side_pick") && { target: null }),
                ...(action === "decider" && { actors: "system", blind: false, count: 1 }),
                ...(action === "side_pick" && { actors: step.actors === "system" ? "first" : step.actors, blind: false, count: 1 }),
                ...(action === "pick" && kind === CHARACTER_PICK_BAN_KIND && { blind: false }),
              });
            }}>
            <SelectTrigger id={`${ids}-action`}><SelectValue /></SelectTrigger>
            <SelectContent>
              {Array.from(new Set([...actions, step.action])).map((action) => (
                <SelectItem key={action} value={action} disabled={!actions.includes(action)}>{t(`action.${action}`)}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${ids}-count`}>{t("step.count")}</FieldLabel>
          <NumberInput
            id={`${ids}-count`}
            className="w-24"
            integer
            min={1}
            max={20}
            disabled={disabled || step.action === "side_pick" || step.action === "decider"}
            value={step.count}
            onValueChange={(value) => onChange({ count: value ?? 1 })}
          />
          <FieldDescription>{t("step.countHint")}</FieldDescription>
        </Field>

      </div>

      <Collapsible defaultOpen={advanced}>
        <CollapsibleTrigger asChild>
          <Button type="button" variant="ghost" size="sm" className="group/trigger">
            {t("step.more")}<ChevronDown aria-hidden className={triggerChevronClass} />
          </Button>
        </CollapsibleTrigger>
        <CollapsibleContent className="space-y-4 pt-3">
        <Field>
          <FieldLabel htmlFor={`${ids}-min`}>{t("step.min")}</FieldLabel>
          <NumberInput
            id={`${ids}-min`}
            className="w-24"
            integer
            min={0}
            max={step.count}
            disabled={disabled}
            placeholder={t("step.minAuto")}
            value={step.min}
            onValueChange={(value) => onChange({ min: value })}
          />
          <FieldDescription>{t("step.minHint")}</FieldDescription>
        </Field>

      <Field orientation="horizontal">
        <Switch
          id={`${ids}-blind`}
          checked={step.blind}
          disabled={disabled || step.actors === "system" || step.action === "side_pick" || (kind === CHARACTER_PICK_BAN_KIND && step.action === "pick")}
          onCheckedChange={(checked) => onChange({ blind: checked })}
        />
        <FieldContent>
          <FieldLabel htmlFor={`${ids}-blind`}>{t("step.blind")}</FieldLabel>
          <FieldDescription>{t("step.blindHint")}</FieldDescription>
        </FieldContent>
      </Field>

      {(kind === CHARACTER_PICK_BAN_KIND && ["ban", "pick", "protect"].includes(step.action) && step.actors !== "system") || step.target != null ? (
        <Field orientation="horizontal">
          <Switch
            id={`${ids}-target`}
            checked={step.target != null}
            disabled={disabled}
            onCheckedChange={(checked) =>
              onChange({ target: checked ? "opponent_player" : null })
            }
          />
          <FieldContent>
            <FieldLabel htmlFor={`${ids}-target`}>{t("step.target")}</FieldLabel>
            <FieldDescription>{t("step.targetHint")}</FieldDescription>
          </FieldContent>
        </Field>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        {isBan || step.lifetime != null ? (
          <Field>
            <FieldLabel htmlFor={`${ids}-lifetime`}>{t("step.lifetime")}</FieldLabel>
            <NumberInput
              id={`${ids}-lifetime`}
              className="w-24"
              integer
              min={1}
              disabled={disabled}
              placeholder={t("step.lifetimeSeries")}
              value={step.lifetime}
              onValueChange={(value) => onChange({ lifetime: value })}
            />
            <FieldDescription>{t("step.lifetimeHint")}</FieldDescription>
          </Field>
        ) : null}

        <Field>
          <FieldLabel htmlFor={`${ids}-timer`}>{t("step.timer")}</FieldLabel>
          <NumberInput
            id={`${ids}-timer`}
            className="w-28"
            integer
            min={5}
            disabled={disabled}
            placeholder={t("step.timerInherit")}
            value={step.timer_seconds}
            onValueChange={(value) => onChange({ timer_seconds: value })}
          />
          <FieldDescription>{t("step.timerHint")}</FieldDescription>
        </Field>

        <Field>
          <FieldLabel htmlFor={`${ids}-timeout`}>{t("step.onTimeout")}</FieldLabel>
          <Select
            value={step.on_timeout ?? INHERIT}
            disabled={disabled}
            onValueChange={(value) =>
              onChange({ on_timeout: value === INHERIT ? null : (value as PickBanTimeoutPolicy) })
            }
          >
            <SelectTrigger id={`${ids}-timeout`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value={INHERIT}>{t("step.onTimeoutInherit")}</SelectItem>
              {PICK_BAN_TIMEOUTS.map((policy) => (
                <SelectItem key={policy} value={policy}>
                  {t(`onTimeout.${policy}`)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </Field>

        <Field>
          <FieldLabel htmlFor={`${ids}-dispute`}>{t("step.disputeMax")}</FieldLabel>
          <div className="flex items-center gap-2">
            <Switch
              id={`${ids}-dispute`}
              checked={step.dispute.enabled}
              disabled={disabled}
              onCheckedChange={(checked) =>
                onChange({
                  dispute: { enabled: checked, max: checked ? Math.max(1, step.dispute.max) : 0 },
                })
              }
            />
            <NumberInput
              className="w-20"
              integer
              min={0}
              max={5}
              aria-label={t("step.disputeMax")}
              disabled={disabled || !step.dispute.enabled}
              value={step.dispute.max}
              onValueChange={(value) =>
                onChange({ dispute: { ...step.dispute, max: value ?? 0 } })
              }
            />
          </div>
          <FieldDescription>{t("step.disputeHint")}</FieldDescription>
        </Field>
      </div>

      <ConditionField
        label={t("step.eligible")}
        description={t("step.eligibleHint")}
        value={step.eligible}
        context="item"
        kind={kind}
        catalog={catalog}
        catalogue={catalogue}
        hasTarget={step.target != null}
        disabled={disabled}
        onChange={(next) => onChange({ eligible: next })}
      />

      <ConstraintList
        constraints={step.constraints}
        kind={kind}
        catalog={catalog}
        catalogue={catalogue}
        groups={groups}
        hasTarget={step.target != null}
        disabled={disabled}
        onChange={(next) => onChange({ constraints: next })}
      />
        </CollapsibleContent>
      </Collapsible>
    </div>
  );
}

function ConstraintList({
  constraints,
  kind,
  catalog,
  catalogue,
  groups,
  hasTarget,
  disabled,
  onChange,
}: Readonly<{
  constraints: PickBanConstraint[];
  kind: PickBanKind;
  catalog: PickBanRulesCatalog | undefined;
  catalogue: CatalogueItem[];
  groups: string[];
  hasTarget: boolean;
  disabled?: boolean;
  onChange: (next: PickBanConstraint[]) => void;
}>) {
  const t = useTranslations("pickBan.rules");
  const specs = (catalog?.constraints ?? []).filter(
    (spec) => hasTarget || !spec.requires_target
  );

  const constraintLabel = (type: string) => {
    const key = `constraint.${type}` as "constraint.one_per_target";
    return t.has(key) ? t(key) : type;
  };

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-2">
        <p className="text-body font-medium">{t("step.constraints")}</p>
        <Select
          value={NONE}
          disabled={disabled || specs.length === 0}
          onValueChange={(type) => onChange([...constraints, { type, params: {} }])}
        >
          <SelectTrigger size="sm" className="h-7 w-48" aria-label={t("step.addConstraint")}>
            <span className="flex items-center gap-1.5">
              <Plus aria-hidden className="size-3.5" />
              {t("step.addConstraint")}
            </span>
          </SelectTrigger>
          <SelectContent>
            {specs.map((spec) => (
              <SelectItem key={spec.type} value={spec.type}>
                {constraintLabel(spec.type)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {constraints.length === 0 ? (
        <p className="text-caption text-muted-foreground">{t("step.noConstraints")}</p>
      ) : (
        <ul className="flex flex-col divide-y divide-border">
          {constraints.map((constraint, index) => {
            const spec = specs.find((candidate) => candidate.type === constraint.type);
            return (
              <li
                key={`${constraint.type}-${index}`}
                className="py-2"
              >
                <div className="flex items-center gap-2">
                  <span className="text-caption font-medium">{constraintLabel(constraint.type)}</span>
                  <div className="flex-1" />
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon"
                    className="size-6"
                    disabled={disabled}
                    aria-label={t("step.removeConstraint", {
                      constraint: constraintLabel(constraint.type),
                    })}
                    onClick={() => onChange(constraints.filter((_, at) => at !== index))}
                  >
                    <Trash2 aria-hidden className="size-3.5 text-destructive" />
                  </Button>
                </div>
                <ParamFields
                  specs={spec?.params ?? []}
                  params={constraint.params}
                  setParam={(key, value) =>
                    onChange(
                      constraints.map((existing, at) =>
                        at === index
                          ? { ...existing, params: { ...existing.params, [key]: value } }
                          : existing
                      )
                    )
                  }
                  controlName={(field) => `${field} · ${constraintLabel(constraint.type)}`}
                  kind={kind}
                  groups={groups}
                  catalogue={catalogue}
                  disabled={disabled}
                />
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
