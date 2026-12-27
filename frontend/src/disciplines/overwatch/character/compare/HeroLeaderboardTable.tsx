"use client";

import { useMemo, type ReactNode } from "react";
import { RotateCcw } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { SearchField } from "@craazzzyyfoxx/admin-kit/ui/search-field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@craazzzyyfoxx/admin-kit/ui/select";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@craazzzyyfoxx/admin-kit/ui/table";
import { ThresholdPopover } from "@/components/ui/threshold-popover";
import type { CharacterLeaderboardEntry } from "@/types/statistics.types";
import type { DivisionGrid, DivisionGridVersion } from "@/types/workspace.types";

import { MIN_GAMES_OPTIONS, type RankedEntry } from "./board";
import LeaderboardRow, { type StatCellSpec } from "./LeaderboardRow";
import { ALL_STAT_OPTIONS, COL, type StatKey } from "./stat-columns";
import StatColumnHeader from "./StatColumnHeader";

const SKELETON_ROWS = 15;

interface HeroLeaderboardTableProps {
  /** The board's accessible name: whose players it ranks. */
  label: string;
  discipline: string;
  tournamentId: number | undefined;
  /** The host's tournament picker, in the toolbar. */
  filterSlot: ReactNode;
  /** Every player at the sample floor, ranked: the scale of the bars and of the best tenth. */
  ranked: readonly RankedEntry[];
  /** The rows on screen: the search's matches, cut to what the reader asked to see. */
  rows: readonly RankedEntry[];
  /** The reader's own row, kept over the first place; `null` rank under the sample floor. */
  pinned: { entry: CharacterLeaderboardEntry; rank: number | null } | null;
  /** The reader's own player ids. */
  ownIds: ReadonlySet<number>;
  /** The comparison of a player with the reader; `null` without a player of the reader's own. */
  compareHref: (userId: number) => string | null;
  /** How many rows the search matches in all. */
  matchCount: number;
  /** Players under the sample floor, left off the board. */
  hiddenCount: number;
  minGames: number;
  /** The grids the rows' divisions are numbers on (`division_grid_version_id`). */
  grids: readonly DivisionGridVersion[];
  /** The read's own grid, for a row naming no version (the workspace's; the game's native ladder across workspaces). */
  divisionGrid: DivisionGrid;
  query: string;
  onQueryChange: (value: string) => void;
  isLoading: boolean;
  columnKeys: StatKey[];
  /** Index into `columnKeys` of the column that drives the shared row order. */
  sortIndex: number;
  sortDir: "asc" | "desc";
  /** Rows the next "show more" adds; 0 when every match is on screen. */
  moreCount: number;
  onMinGamesChange: (value: number) => void;
  onColumnSelect: (colIndex: number, key: StatKey) => void;
  onSortChange: (colIndex: number) => void;
  /** Back to the class's columns and order; absent while the board shows them. */
  onResetColumns: (() => void) | undefined;
  onShowMore: () => void;
}

const HeroLeaderboardTable = ({
  label,
  discipline,
  tournamentId,
  filterSlot,
  ranked,
  rows,
  pinned,
  ownIds,
  compareHref,
  matchCount,
  hiddenCount,
  minGames,
  grids,
  divisionGrid,
  query,
  onQueryChange,
  isLoading,
  columnKeys,
  sortIndex,
  sortDir,
  moreCount,
  onMinGamesChange,
  onColumnSelect,
  onSortChange,
  onResetColumns,
  onShowMore
}: HeroLeaderboardTableProps) => {
  const t = useTranslations();

  // One scale per column over every ranked player (not the rows on screen), so a colour means the same thing
  // whatever the search or the "show more" cut leaves visible.
  const cells = useMemo<StatCellSpec[]>(
    () =>
      columnKeys.map((key) => {
        const def = COL[key];
        return { def, sorted: ranked.map(({ entry }) => def.getValue(entry)).sort((a, b) => a - b) };
      }),
    [columnKeys, ranked]
  );
  const gridById = useMemo(() => new Map(grids.map((grid) => [grid.id, grid])), [grids]);

  const emptyMessage = query
    ? t("users.heroesCompare.table.noMatches", { query: query.trim() })
    : hiddenCount > 0
      ? t("users.heroesCompare.table.allBelowFloor", { min: minGames })
      : tournamentId
        ? t("users.heroesCompare.table.noDataInTournament")
        : t("users.heroesCompare.table.noData");

  /** A stat already in a column orders the board by it; any other takes the sorted column's place. */
  const showStat = (key: StatKey) => {
    const shown = columnKeys.indexOf(key);
    if (shown >= 0) onSortChange(shown);
    else onColumnSelect(sortIndex, key);
  };

  const row = (entry: CharacterLeaderboardEntry, rank: number | null, key: string | number) => {
    const isOwn = ownIds.has(entry.user_id);
    return (
      <LeaderboardRow
        key={key}
        entry={entry}
        rank={rank}
        cells={cells}
        sortIndex={sortIndex}
        grid={
          (entry.division_grid_version_id == null ? undefined : gridById.get(entry.division_grid_version_id)) ??
          divisionGrid
        }
        discipline={discipline}
        isOwn={isOwn}
        gamesToRank={rank === null ? minGames - entry.games_played : undefined}
        compareHref={isOwn ? null : compareHref(entry.user_id)}
      />
    );
  };

  return (
    <Card asChild>
      <section aria-label={label} className="overflow-hidden">
        <div className="flex flex-wrap items-center gap-2 border-b border-[color:var(--aqt-border)] px-3 py-3 sm:px-4">
          <SearchField
            value={query}
            onValueChange={onQueryChange}
            label={t("users.heroesCompare.filters.searchPlayer")}
            placeholder={t("users.heroesCompare.filters.searchPlayer")}
            containerClassName="w-full sm:w-52"
          />
          {/* Under `xl` the table has room for one stat: this picks which. */}
          <Select value={columnKeys[sortIndex]} onValueChange={showStat}>
            <SelectTrigger
              size="sm"
              aria-label={t("users.heroesCompare.filters.stat")}
              className="w-auto max-sm:flex-1 xl:hidden"
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {ALL_STAT_OPTIONS.map((option) => (
                <SelectItem key={option.key} value={option.key}>
                  {t(option.labelKey)}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          {filterSlot}
          <ThresholdPopover
            label={t("users.heroesCompare.filters.minGames")}
            hint={t("users.heroesCompare.filters.minGamesHint")}
            triggerLabel={t("users.heroesCompare.filters.minGamesValue", { value: minGames })}
            value={minGames}
            options={MIN_GAMES_OPTIONS}
            onChange={onMinGamesChange}
          />
          {onResetColumns ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={onResetColumns}
              title={t("users.heroesCompare.filters.resetColumnsTitle")}
            >
              <RotateCcw aria-hidden />
              {t("users.heroesCompare.filters.resetColumns")}
            </Button>
          ) : null}
          <p className="text-caption text-[color:var(--aqt-fg-dim)] max-lg:w-full lg:ml-auto">
            {t("users.heroesCompare.table.per10")}
            <span className="max-xl:hidden"> {t("users.heroesCompare.table.topTenth")}</span>
          </p>
        </div>

        <Table aria-label={label} aria-busy={isLoading} className="table-fixed">
          <TableHeader>
            <TableRow>
              <TableHead scope="col" className="w-12 sm:w-16">
                <span className="sr-only">{t("users.heroesCompare.table.rank")}</span>
              </TableHead>
              <TableHead scope="col">{t("users.heroesCompare.table.player")}</TableHead>
              <TableHead scope="col" className="w-26 px-3 text-right max-sm:hidden">
                {t("users.heroesCompare.table.games")}
              </TableHead>
              {columnKeys.map((key, i) => (
                <StatColumnHeader
                  key={`${key}-${i}`}
                  def={COL[key]}
                  options={ALL_STAT_OPTIONS}
                  isActive={i === sortIndex}
                  sortDir={sortDir}
                  onSort={() => onSortChange(i)}
                  onSelect={(k) => onColumnSelect(i, k)}
                />
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {isLoading ? (
              Array.from({ length: SKELETON_ROWS }, (_, r) => (
                <TableRow key={r} className="h-12 hover:bg-transparent">
                  <TableCell colSpan={columnKeys.length + 3} className="px-4">
                    <Skeleton className="h-4 w-full" />
                  </TableCell>
                </TableRow>
              ))
            ) : (
              <>
                {pinned ? row(pinned.entry, pinned.rank, "own") : null}
                {rows.map(({ entry, rank }) => row(entry, rank, entry.user_id))}
                {rows.length === 0 ? (
                  <TableRow className="hover:bg-transparent">
                    <TableCell
                      colSpan={columnKeys.length + 3}
                      className="py-16 text-center text-body text-[color:var(--aqt-fg-dim)]"
                    >
                      {emptyMessage}
                    </TableCell>
                  </TableRow>
                ) : null}
              </>
            )}
          </TableBody>
        </Table>

        {!isLoading && (hiddenCount > 0 || moreCount > 0) ? (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-t border-[color:var(--aqt-border)] px-4 py-3 text-caption text-[color:var(--aqt-fg-muted)]">
            {hiddenCount > 0 ? (
              <p>
                {t("users.heroesCompare.table.belowFloor", { count: hiddenCount, min: minGames })}{" "}
                <Button
                  type="button"
                  variant="link"
                  size="inline"
                  onClick={() => onMinGamesChange(1)}
                  className="text-[color:var(--aqt-teal)]"
                >
                  {t("users.heroesCompare.table.showBelowFloor")}
                </Button>
              </p>
            ) : null}
            {moreCount > 0 ? (
              <div className="ml-auto flex flex-wrap items-center gap-x-4 gap-y-2">
                <span className="tabular-nums">
                  {t("users.heroesCompare.table.showing", { shown: rows.length, total: matchCount })}
                </span>
                <Button type="button" variant="outline" size="sm" onClick={onShowMore}>
                  {t("users.heroesCompare.table.showMore", { count: moreCount })}
                </Button>
              </div>
            ) : null}
          </div>
        ) : null}
      </section>
    </Card>
  );
};

export default HeroLeaderboardTable;
