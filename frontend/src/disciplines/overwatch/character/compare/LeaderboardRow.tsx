import { memo } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";

import DivisionIcon from "@/components/DivisionIcon";
import PlayerName from "@/components/PlayerName";
import { PodiumBar } from "@/components/site/Podium";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { TableCell, TableRow } from "@craazzzyyfoxx/admin-kit/ui/table";
import { useFormatter } from "@/lib/datetime/client";
import { getDivisionLabel } from "@/lib/divisions/grid";
import { formatSeconds } from "@/lib/format";
import { cn } from "@/lib/utils";
import type { CharacterLeaderboardEntry } from "@/types/statistics.types";
import type { DivisionGrid, DivisionGridVersion } from "@/types/workspace.types";

import { beatsShare, shareOfBest } from "./board";
import RankBadge from "./RankBadge";
import type { StatColumnDef } from "./stat-columns";

/**
 * A stat column plus its values over every ranked player (ascending): the scale of its bars and of its best tenth.
 * Built once per table render and shared by every row, so `memo` below holds.
 */
export interface StatCellSpec {
  def: StatColumnDef;
  sorted: number[];
}

/** A value better than this share of the board is in the accent. */
const TOP_SHARE = 0.9;

/** The player's division crest on the grid the number belongs to, its tier name in the tooltip (DESIGN.md); none without a division. */
const DivisionCrest = ({
  division,
  grid,
  discipline
}: Readonly<{ division: number | null; grid: DivisionGridVersion | DivisionGrid; discipline: string }>) => {
  const t = useTranslations();
  const name = division === null ? undefined : (getDivisionLabel(grid, division) ?? t("common.divisionWithId", { id: String(division) }));
  return (
    <span title={name} className="inline-flex size-6 shrink-0 items-center justify-center">
      {division === null ? null : (
        <DivisionIcon division={division} tournamentGrid={grid} discipline={discipline} width={24} height={24} />
      )}
    </span>
  );
};

interface LeaderboardRowProps {
  entry: CharacterLeaderboardEntry;
  /** `null`: under the sample floor, so not ranked (only the reader's own row is shown then). */
  rank: number | null;
  cells: StatCellSpec[];
  sortIndex: number;
  /** The grid this row's `div` is a number on: its own version, else the read's grid. */
  grid: DivisionGridVersion | DivisionGrid;
  discipline: string;
  /** The reader's own row. */
  isOwn: boolean;
  /** Games the reader still needs to be ranked. */
  gamesToRank?: number;
  /** The comparison of this player with the reader, for a reader with a player of their own. */
  compareHref: string | null;
}

const LeaderboardRow = ({
  entry,
  rank,
  cells,
  sortIndex,
  grid,
  discipline,
  isOwn,
  gamesToRank,
  compareHref
}: LeaderboardRowProps) => {
  const t = useTranslations("users.heroesCompare.table");
  const format = useFormatter();

  return (
    <TableRow aria-current={isOwn ? "true" : undefined} className="group/row h-12">
      <TableCell className="pl-3 text-center sm:pl-4">{rank === null ? "—" : <RankBadge rank={rank} />}</TableCell>
      <TableCell className="relative">
        <div className="flex min-w-0 items-center gap-2">
          <DivisionCrest division={entry.div} grid={grid} discipline={discipline} />
          <div className="min-w-0">
            <PlayerName
              display={entry.display}
              profileTab="heroes"
              tag={isOwn ? "hidden" : undefined}
              className="text-ui text-[color:var(--aqt-fg)]"
            />
            {isOwn ? (
              <span className="block text-label text-[color:var(--aqt-fg-muted)]">
                {gamesToRank ? t("toRank", { count: gamesToRank }) : t("you")}
              </span>
            ) : null}
          </div>
        </div>
        {compareHref ? (
          // Over the end of the name, for a pointer and the keyboard; a finger has neither, so it gets none.
          <Button
            asChild
            variant="outline"
            size="xs"
            className="absolute right-2 top-1/2 -translate-y-1/2 bg-[color:var(--aqt-card-2)] opacity-0 focus-visible:opacity-100 group-hover/row:opacity-100 pointer-coarse:hidden"
          >
            <Link href={compareHref} prefetch={false} aria-label={t("compareWithMe", { name: entry.display.name })}>
              {t("compare")}
            </Link>
          </Button>
        ) : null}
      </TableCell>
      <TableCell className="px-3 text-right leading-tight max-sm:hidden">
        <span className="block font-medium tabular-nums text-[color:var(--aqt-fg)]">{entry.games_played}</span>
        <span className="block whitespace-nowrap text-label tabular-nums text-[color:var(--aqt-fg-faint)]">
          {formatSeconds(format, entry.playtime_seconds)}
        </span>
      </TableCell>
      {cells.map(({ def, sorted }, i) => {
        const value = def.getValue(entry);
        const share = beatsShare(sorted, value, def.ascending);
        const text = def.formatValue(format, value);
        const title = rank === null ? undefined : t("beats", { value: share });
        if (i === sortIndex) {
          const best = (def.ascending ? sorted[0] : sorted.at(-1)) ?? value;
          return (
            <TableCell key={`${def.key}-${i}`} title={title} className="px-3">
              <div className="flex flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-3">
                <span className="text-body font-bold tabular-nums text-[color:var(--aqt-fg)] sm:w-14">{text}</span>
                <PodiumBar share={shareOfBest(best, value, def.ascending)} className="h-1.5 w-full sm:w-auto sm:flex-1" />
                <span className="text-label tabular-nums text-[color:var(--aqt-fg-faint)] sm:hidden">
                  {t("gamesCount", { count: entry.games_played })}
                </span>
              </div>
            </TableCell>
          );
        }
        const top = rank !== null && sorted.length > 1 && share >= TOP_SHARE;
        return (
          <TableCell
            key={`${def.key}-${i}`}
            title={title}
            className={cn(
              "px-3 text-right text-body tabular-nums max-xl:hidden",
              top ? "font-semibold text-[color:var(--aqt-teal)]" : "text-[color:var(--aqt-fg-muted)]"
            )}
          >
            {text}
          </TableCell>
        );
      })}
    </TableRow>
  );
};

// Memoized: a search or "show more" re-renders the table while most rows stay as they were.
export default memo(LeaderboardRow);
