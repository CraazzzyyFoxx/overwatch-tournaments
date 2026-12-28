"use client";

import { memo, type KeyboardEvent } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Checkbox } from "@craazzzyyfoxx/admin-kit/ui/checkbox";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow
} from "@craazzzyyfoxx/admin-kit/ui/table";
import { TONE_TEXT } from "@craazzzyyfoxx/admin-kit/ui/tone";

import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { RankCrest } from "@/components/RankCrest";
import { NumberInput } from "@/components/ui/number-input";
import { useRoleCodeName } from "@/hooks/useRoleName";
import { getDivisionLabel, resolveDivisionFromRank } from "@/lib/divisions/grid";
import { showsRoles } from "@/lib/roster/ontology";
import { roleOf } from "@/lib/roster/role-ref";
import { cn } from "@/lib/utils";
import type { RegistrationRankAutofillPlayer } from "@/types/balancer-admin.types";
import type { DisciplineMetadata } from "@/types/discipline.types";
import type { DivisionGrid } from "@/types/workspace.types";

import {
  changesRank,
  needsRank,
  playerLabel,
  roleKey,
  shownRank,
  startRank,
  type PlayerPlan,
  type PlayerRankEdits,
  type RankEdits
} from "../ranks-table";

type SuggestionColumn = "native" | "best" | "previous";

const ROW = "[data-rank-row]";
const FIELD = '[data-col="rank"]';

/**
 * Enter and Up/Down keep the column and change the line; Left leaves the field, from its start, for
 * the line's suggestions and its checkbox, which Tab skips, and Right comes back.
 */
function onGridKeyDown(event: KeyboardEvent<HTMLTableElement>) {
  if (event.altKey || event.ctrlKey || event.metaKey) return;
  const cell = (event.target as HTMLElement).closest<HTMLElement>("[data-col]");
  const row = cell?.closest<HTMLElement>(ROW);
  if (!cell || !row) return;
  const field = cell instanceof HTMLInputElement ? cell : null;

  let next: HTMLElement | null | undefined = null;
  if (event.key === "ArrowUp" || event.key === "ArrowDown" || (event.key === "Enter" && field)) {
    const rows = [...event.currentTarget.querySelectorAll<HTMLElement>(ROW)];
    const step = event.key === "ArrowUp" || (event.key === "Enter" && event.shiftKey) ? -1 : 1;
    const target = rows[rows.indexOf(row) + step];
    next =
      target?.querySelector<HTMLElement>(`[data-col="${cell.dataset.col}"]:not(:disabled)`) ??
      target?.querySelector<HTMLElement>(FIELD);
  } else if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
    // Inside the number the arrows still move the caret.
    if (field && (event.key === "ArrowRight" || field.selectionStart !== 0)) return;
    const cells = [...row.querySelectorAll<HTMLElement>("[data-col]:not(:disabled)")];
    next = cells[cells.indexOf(cell) + (event.key === "ArrowLeft" ? -1 : 1)];
  } else {
    return;
  }
  event.preventDefault();
  next?.focus();
}

interface RankPlayerRowsProps {
  player: RegistrationRankAutofillPlayer;
  edits: PlayerRankEdits | undefined;
  /** The saved ranks under the typed ones, and those a refused save named: one that is no longer the current was
   * changed by someone else. */
  seen: PlayerRankEdits | undefined;
  refused: PlayerRankEdits | undefined;
  selected: boolean;
  /** A save would do something for this player. */
  selectable: boolean;
  overwrite: boolean;
  grid: DivisionGrid;
  ontology: DisciplineMetadata | null;
  withRoles: boolean;
  /** `rank` is `undefined` back at the starting rank; `saved` is the rank it would replace. */
  onRank: (registrationId: number, key: string, rank: number | null | undefined, saved: number | null) => void;
  onToggle: (registrationId: number, selected: boolean) => void;
}

/** One player's lines. Memoised: a keystroke re-renders the edited player, not the other 149. */
const RankPlayerRows = memo(function RankPlayerRows({
  player,
  edits,
  seen,
  refused,
  selected,
  selectable,
  overwrite,
  grid,
  ontology,
  withRoles,
  onRank,
  onToggle
}: Readonly<RankPlayerRowsProps>) {
  const t = useTranslations("rankAutofill");
  const nameOfRole = useRoleCodeName(ontology);
  const name = playerLabel(player);
  const withNative = ontology?.discipline.capabilities.native_rank_collection === true;
  const floor = grid.tiers.length > 0 ? Math.min(...grid.tiers.map((tier) => tier.rank_min)) : 0;

  const nameCell = (
    <TableCell rowSpan={Math.max(player.roles.length, 1)} className="py-1 align-top">
      <div className="flex min-h-8 items-center gap-2">
        <Checkbox
          data-col="select"
          tabIndex={-1}
          checked={selected}
          disabled={!selectable}
          onCheckedChange={(checked) => onToggle(player.registration_id, checked === true)}
          aria-label={t("selectAria", { name })}
        />
        <span className="min-w-0 font-medium wrap-anywhere">{name}</span>
      </div>
    </TableCell>
  );

  if (player.roles.length === 0) {
    return (
      <TableRow>
        {nameCell}
        <TableCell colSpan={6} className="text-muted-foreground">
          {t("noRoles")}
        </TableCell>
      </TableRow>
    );
  }

  return player.roles.map((role, index) => {
    const key = roleKey(role);
    const rank = shownRank(role, edits, overwrite);
    const changed = changesRank(role, rank);
    const roleCode = roleOf(role.role);
    const who = withRoles ? `${name}, ${nameOfRole(roleCode)}` : name;
    const setRank = (next: number | null) =>
      onRank(
        player.registration_id,
        key,
        next === startRank(role, overwrite) ? undefined : next,
        role.current_rank_value
      );
    const changedByOthers = [seen?.[key], refused?.[key]].some(
      (saved) => saved !== undefined && saved !== role.current_rank_value
    );

    const suggestion = (column: SuggestionColumn, value: number | null | undefined, from?: string | null) => {
      if (value == null) return null;
      const division = getDivisionLabel(grid, resolveDivisionFromRank(grid, value));
      const source = from ? `${t(`columns.${column}`)}, ${from}` : t(`columns.${column}`);
      return (
        <Button
          type="button"
          size="sm"
          variant={rank === value ? "accent" : "ghost"}
          className="gap-1.5 px-1.5 tabular-nums"
          data-col={column}
          tabIndex={-1}
          aria-pressed={rank === value}
          aria-label={t("suggestionAria", {
            source,
            rank: division ? `${value}, ${division}` : String(value),
            who
          })}
          title={division ?? undefined}
          onClick={() => setRank(value)}
        >
          <RankCrest rank={value} grid={grid} size={20} tooltip={false} />
          {value}
        </Button>
      );
    };

    return (
      <TableRow
        key={key}
        data-rank-row=""
        // One hairline per player, not per role.
        className={cn(index < player.roles.length - 1 && "border-b-0")}
      >
        {index === 0 ? nameCell : null}
        {withRoles ? (
          <TableCell className="py-1">
            {/* Without the game's metadata an icon would be the same "?" on every line. */}
            {ontology ? (
              <PlayerRoleIcon role={{ dimension: role.role.dimension, role: roleCode }} ontology={ontology} size={18} />
            ) : (
              nameOfRole(roleCode)
            )}
          </TableCell>
        ) : null}
        {withNative ? (
          <>
            <TableCell className="py-1">{suggestion("native", role.native_rank_value)}</TableCell>
            <TableCell className="py-1">{suggestion("best", role.best_rank_value)}</TableCell>
          </>
        ) : null}
        <TableCell className="py-1">
          <div className="flex items-center gap-2">
            {suggestion("previous", role.previous_rank_value, role.previous_tournament_name)}
            {role.previous_rank_value != null ? (
              <span className="min-w-0 text-label text-muted-foreground wrap-break-word">
                {role.previous_tournament_name}
              </span>
            ) : null}
          </div>
        </TableCell>
        <TableCell className="py-1">
          <div className="relative">
            <NumberInput
              integer
              size="sm"
              data-col="rank"
              // Only a floor, as in the player's card.
              min={floor}
              typedOnly
              value={rank}
              // An emptied field keeps the saved rank, so it goes on showing it.
              placeholder={role.current_rank_value === null ? undefined : String(role.current_rank_value)}
              onValueChange={setRank}
              onFocus={(event) => event.currentTarget.select()}
              aria-label={t("rankAria", { who })}
              className={cn("scroll-mt-24 scroll-mb-28 pr-9", changed && "border-primary")}
            />
            {rank !== null ? (
              <span className="pointer-events-none absolute inset-y-0 right-2 flex items-center">
                <RankCrest rank={rank} grid={grid} size={20} tooltip={false} />
              </span>
            ) : null}
          </div>
        </TableCell>
        <TableCell className="py-1 tabular-nums">
          {/* What is not saved yet; a saved rank left as it is says nothing. */}
          {changedByOthers ? (
            <span className={TONE_TEXT.warning}>
              {role.current_rank_value === null
                ? t("clearedByOthers")
                : t("savedByOthers", { rank: String(role.current_rank_value) })}
            </span>
          ) : changed ? (
            <span className={TONE_TEXT.accent}>
              {role.current_rank_value === null
                ? t("isNew")
                : t("was", { rank: String(role.current_rank_value) })}
            </span>
          ) : needsRank(role, rank) ? (
            <span className={TONE_TEXT.warning}>{t("needsRank")}</span>
          ) : null}
        </TableCell>
      </TableRow>
    );
  });
});

interface RanksTableProps {
  players: readonly RegistrationRankAutofillPlayer[];
  plans: ReadonlyMap<number, PlayerPlan>;
  selectedIds: ReadonlySet<number>;
  edits: RankEdits;
  seen: RankEdits;
  refused: RankEdits;
  overwrite: boolean;
  /** The tournament's grid: every rank here is on it. */
  grid: DivisionGrid;
  ontology: DisciplineMetadata | null;
  onRank: RankPlayerRowsProps["onRank"];
  onToggle: RankPlayerRowsProps["onToggle"];
  onToggleAll: (registrationIds: number[], selected: boolean) => void;
}

/** A line per player and role: the suggestions side by side and the rank that will be saved. */
export function RanksTable({
  players,
  plans,
  selectedIds,
  edits,
  seen,
  refused,
  overwrite,
  grid,
  ontology,
  onRank,
  onToggle,
  onToggleAll
}: Readonly<RanksTableProps>) {
  const t = useTranslations("rankAutofill");
  // Until the game's metadata is there, several roles on a player already say the game has roles to tell apart.
  const withRoles = ontology ? showsRoles(ontology) : players.some((player) => player.roles.length > 1);
  const isSelectable = (id: number) => {
    const plan = plans.get(id);
    return plan !== undefined && (plan.changes > 0 || plan.joins);
  };
  const selectable = players.map((player) => player.registration_id).filter(isSelectable);
  const selectedCount = selectable.filter((id) => selectedIds.has(id)).length;

  return (
    <Table
      role="grid"
      aria-label={t("tableAria")}
      className="min-w-[52rem]"
      wrapperClassName="lg:overflow-visible"
      onKeyDown={onGridKeyDown}
    >
      <TableHeader className="bg-card lg:sticky lg:top-12 lg:z-10">
        <TableRow>
          <TableHead scope="col" className="w-56">
            <span className="flex items-center gap-2">
              <Checkbox
                checked={
                  selectedCount > 0 && (selectedCount === selectable.length || "indeterminate")
                }
                disabled={selectable.length === 0}
                onCheckedChange={(checked) => onToggleAll(selectable, checked === true)}
                aria-label={t("selectAllAria")}
              />
              {t("columns.player")}
            </span>
          </TableHead>
          {withRoles ? (
            <TableHead scope="col" className="w-14">
              {t("columns.role")}
            </TableHead>
          ) : null}
          {ontology?.discipline.capabilities.native_rank_collection ? (
            <>
              <TableHead scope="col" className="w-24">
                {t("columns.native")}
              </TableHead>
              <TableHead scope="col" className="w-24" title={t("columns.bestHint")}>
                {t("columns.best")}
              </TableHead>
            </>
          ) : null}
          <TableHead scope="col">{t("columns.previous")}</TableHead>
          <TableHead scope="col" className="w-32">
            {t("columns.rank")}
          </TableHead>
          <TableHead scope="col" className="w-28">
            {t("columns.change")}
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {players.map((player) => (
          <RankPlayerRows
            key={player.registration_id}
            player={player}
            edits={edits[player.registration_id]}
            seen={seen[player.registration_id]}
            refused={refused[player.registration_id]}
            selected={selectedIds.has(player.registration_id)}
            selectable={isSelectable(player.registration_id)}
            overwrite={overwrite}
            grid={grid}
            ontology={ontology}
            withRoles={withRoles}
            onRank={onRank}
            onToggle={onToggle}
          />
        ))}
      </TableBody>
    </Table>
  );
}
