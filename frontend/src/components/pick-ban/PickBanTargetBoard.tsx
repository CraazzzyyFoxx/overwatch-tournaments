"use client";

import { Repeat2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { PersonLabel } from "@/components/PlayerName";
import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { RankCrest } from "@/components/RankCrest";
import { Card, CardContent, CardHeader, CardTitle } from "@craazzzyyfoxx/admin-kit/ui/card";
import { RowButton } from "@craazzzyyfoxx/admin-kit/ui/row-button";
import { useDivisionGrid } from "@/hooks/useCurrentWorkspace";
import { useRoleName } from "@/hooks/useRoleName";
import { findRole, type RoleOntology } from "@/lib/roster/ontology";
import { cn } from "@/lib/utils";
import type { PickBanTarget } from "@/types/tournament.types";

import { CHARACTER_PICK_BAN_KIND } from "./pick-ban-model";
import type { PickBanItemLike } from "./PickBanGrid";
import { PickBanItemThumb } from "./PickBanItemThumb";
import { PickBanPlayerHeroes } from "./PickBanPlayerHeroes";

/**
 * The opponent's roster, as the board a per-player ban step is played on: the captain picks WHO first, then which
 * hero, and the legal heroes differ per row. Selecting a player is what narrows the grid (`eligible.by_target`); one
 * who already holds an assignment shows it, so the slots read as "done / still to do".
 *
 * Beside the pool it is a list; above it (below `lg`) a strip of slots, so the pool stays in reach of the thumb.
 */
export function PickBanTargetBoard({
  targets,
  previousMatchId,
  selectedPlayerId,
  assignedByPlayer,
  itemsById,
  onSelect,
  teamName,
  discipline,
  ontology = null,
  disabled = false
}: Readonly<{
  targets: PickBanTarget[];
  previousMatchId: number | null;
  selectedPlayerId: number | null;
  /** Item id already assigned to a player in the viewer's own draft. */
  assignedByPlayer: Record<number, number | undefined>;
  itemsById: Record<number, PickBanItemLike | undefined>;
  onSelect: (playerId: number) => void;
  /** The opponent's team name — whose roster this is. */
  teamName: string;
  discipline: string;
  /** The owner's scoped role dictionary: names and artwork of the targets' roles. Absent: neutral unknown. */
  ontology?: RoleOntology | null;
  /** True once the draft is locked: the rows stay readable, they stop moving. */
  disabled?: boolean;
}>) {
  const t = useTranslations("pickBan.room");
  const divisionGrid = useDivisionGrid(discipline);
  const nameOf = useRoleName();

  return (
    <Card data-pick-ban-targets>
      <CardHeader className="pb-3 max-lg:sr-only">
        <CardTitle asChild className="font-display text-title font-bold">
          <h2>{t("target.title")}</h2>
        </CardTitle>
        <p className="text-body text-[color:var(--aqt-fg-muted)]">{t("target.hint", { team: teamName })}</p>
      </CardHeader>
      <CardContent className="px-3 max-lg:p-2">
        <ul
          className="grid gap-1 lg:flex lg:flex-col"
          style={{ gridTemplateColumns: `repeat(${targets.length}, minmax(0, 1fr))` }}
        >
          {targets.map((target) => {
            const assignedId = assignedByPlayer[target.player_id];
            const assigned = assignedId != null ? itemsById[assignedId] : undefined;
            const assignedName =
              assignedId != null ? (assigned?.name ?? t("hero.itemNumber", { id: assignedId })) : null;
            const selected = selectedPlayerId === target.player_id;
            // The target's own leaf role, named by the owner's dictionary; an unknown ref keeps its code.
            const role = ontology ? findRole(ontology, target.role) : null;
            const roleText = role ? nameOf(role) : (target.role?.role ?? null);
            return (
              // Below `lg` the button and the selected player's heroes are cells of the strip itself.
              <li key={target.player_id} className="max-lg:contents lg:grid">
                <RowButton
                  disabled={disabled}
                  data-target-player={target.player_id}
                  aria-pressed={selected}
                  onClick={() => onSelect(target.player_id)}
                  className={cn(
                    "flex min-w-0 items-center gap-3 rounded-xl px-3 py-2 transition-colors disabled:opacity-70 max-lg:flex-col max-lg:gap-1.5 max-lg:px-1 lg:[grid-area:1/1]",
                    selected
                      ? "bg-[color:color-mix(in_srgb,var(--aqt-teal)_12%,transparent)] ring-1 ring-[color:var(--aqt-teal)]"
                      : !disabled && "hover:bg-[color:var(--aqt-overlay-2)]"
                  )}
                >
                  <RankCrest division={target.division} grid={divisionGrid} size={32} className="max-lg:hidden" />
                  <span className="flex min-w-0 flex-col max-lg:order-last max-lg:w-full max-lg:items-center lg:flex-1">
                    <PersonLabel
                      display={target.display}
                      className="block text-body font-semibold max-lg:max-w-full max-lg:text-label"
                      tagClassName="max-lg:hidden"
                    />
                    <span className="flex min-w-0 items-center gap-2.5 text-caption text-[color:var(--aqt-fg-muted)] lg:min-h-6">
                      {roleText != null ? (
                        <span className="flex min-w-0 items-center gap-1">
                          <PlayerRoleIcon role={target.role} ontology={ontology} size={13} decorative />
                          <span className="truncate max-lg:sr-only">{roleText}</span>
                        </span>
                      ) : null}
                      {target.is_substitution ? (
                        <span className="flex shrink-0 items-center gap-1">
                          <Repeat2 className="size-3.5" aria-hidden />
                          <span className="max-lg:sr-only">{t("target.sub")}</span>
                        </span>
                      ) : null}
                    </span>
                  </span>
                  <span className="sr-only">{assignedName ?? t("target.empty")}</span>
                  {assignedName != null ? (
                    <PickBanItemThumb kind={CHARACTER_PICK_BAN_KIND} item={assigned} name={assignedName} size={38} mark="ban" />
                  ) : (
                    <span
                      aria-hidden
                      className={cn(
                        "size-9.5 shrink-0 rounded-full border border-dashed",
                        selected ? "border-[color:var(--aqt-teal)]" : "border-[color:var(--aqt-border-3)]"
                      )}
                    />
                  )}
                </RowButton>
                {/* On the row's second line, between the role and the slot. Not in the button: a failed read offers its own. */}
                <div
                  className={cn(
                    "max-lg:order-last max-lg:col-span-full max-lg:justify-self-center lg:pointer-events-none lg:mb-2 lg:me-16 lg:self-end lg:justify-self-end lg:[grid-area:1/1]",
                    !selected && "max-lg:hidden"
                  )}
                >
                  <PickBanPlayerHeroes playerId={target.player_id} matchId={previousMatchId} />
                </div>
              </li>
            );
          })}
        </ul>
      </CardContent>
    </Card>
  );
}
