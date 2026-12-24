"use client";

import { useId } from "react";
import { useTranslations } from "next-intl";
import { Plus } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import {
  roundScope,
  scopeKey,
  type PlanScope,
  type ScopeRules
} from "@/lib/tournament/pre-game-plan";

import type { TournamentRounds } from "./useTournamentRounds";

/** Whose rules are on screen: the whole tournament's, or an exception for a stage or a round. */
export function ScopeBar({
  scopes,
  selected,
  layout,
  onSelect,
  onAdd,
  onRemove
}: Readonly<{
  /** The whole tournament first. */
  scopes: readonly ScopeRules[];
  selected: PlanScope;
  layout: TournamentRounds;
  onSelect: (scope: PlanScope) => void;
  onAdd: (scope: PlanScope) => void;
  onRemove: (scope: PlanScope) => void;
}>) {
  const t = useTranslations("pickBan.admin.scope");
  const labelId = useId();
  const taken = new Set(scopes.map(({ scope }) => scopeKey(scope)));
  const free = layout.stages
    .map(({ stage, rounds }) => ({
      stage,
      options: [
        // A stage that is the whole tournament has nothing to differ from.
        ...(layout.stages.length > 1
          ? [{ stageId: stage.id, round: null, thirdPlace: false }]
          : []),
        ...rounds.map(roundScope)
      ].filter((scope) => !taken.has(scopeKey(scope)))
    }))
    .filter((one) => one.options.length > 0);

  return (
    <div role="group" aria-labelledby={labelId} className="flex flex-wrap items-center gap-2">
      <span id={labelId} className="text-body text-[color:var(--aqt-fg-muted)]">
        {t("label")}
      </span>
      {scopes.map(({ scope }) => {
        const on = scopeKey(scope) === scopeKey(selected);
        return (
          <Button
            key={scopeKey(scope)}
            type="button"
            size="sm"
            variant={on ? "accent" : "outline"}
            aria-pressed={on}
            title={scope.stageId == null ? undefined : layout.scopeName(scope)}
            onClick={() => onSelect(scope)}
            className="max-w-full"
          >
            <span className="truncate">
              {scope.stageId == null
                ? t(scopes.length > 1 ? "everyoneElse" : "tournament")
                : layout.scopeName(scope)}
            </span>
          </Button>
        );
      })}
      {free.length > 0 ? (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button type="button" size="sm" variant="dashed">
              <Plus aria-hidden />
              {t("add")}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {free.map(({ stage, options }) => (
              <DropdownMenuGroup key={stage.id}>
                {layout.stages.length > 1 ? (
                  <DropdownMenuLabel>{stage.name}</DropdownMenuLabel>
                ) : null}
                {options.map((scope) => (
                  <DropdownMenuItem key={scopeKey(scope)} onSelect={() => onAdd(scope)}>
                    {scope.round == null ? t("wholeStage") : layout.roundName(scope)}
                  </DropdownMenuItem>
                ))}
              </DropdownMenuGroup>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
      {selected.stageId != null ? (
        <Button type="button" size="sm" variant="ghost" onClick={() => onRemove(selected)}>
          {t("remove")}
        </Button>
      ) : null}
    </div>
  );
}
