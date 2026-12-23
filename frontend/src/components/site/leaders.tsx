import type { ReactNode } from "react";
import Link from "next/link";

import { PersonLabel } from "@/components/PlayerName";
import { CardSurface } from "@/components/profile/atoms";
import type { Formatter } from "@/lib/datetime";
import { canonicalDisplay, getPlayerSlug } from "@/lib/player";
import type { PlayerStatistics } from "@/types/statistics.types";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { OpenEmptyRow, OpenLoadError } from "./open-layout";

/** One player leaderboard: its head, then the players as rows with a bar against the leader (a phone keeps the number). */
interface PlayerBoardSpec {
  title: ReactNode;
  sub?: ReactNode;
  hint?: string;
  rows: PlayerStatistics[] | null;
  value: "wins" | "winrate";
  empty?: ReactNode;
}

/**
 * A leaderboard card. Synchronous, with the caller's formatter: it renders inside the boards' own async readers, and
 * in tests through `renderToStaticMarkup`.
 */
export function PlayerBoard({ board, format }: Readonly<{ board: PlayerBoardSpec; format: Formatter }>) {
  const leader = board.rows?.[0]?.value ?? 1;
  return (
    <CardSurface titleAs="h3" title={board.title} subtitle={board.sub ? <span title={board.hint}>{board.sub}</span> : undefined} bodyClassName="p-2">
      {board.rows === null ? (
        <div className="px-2.5"><OpenLoadError /></div>
      ) : board.rows.length === 0 ? (
        <div className="px-2.5"><OpenEmptyRow>{board.empty}</OpenEmptyRow></div>
      ) : (
        <ol>
          {board.rows.map((player, index) => (
            <li key={player.id}>
              <Link
                href={`/users/${getPlayerSlug(player.name)}`}
                prefetch={false}
                title={player.name}
                className="grid min-h-11 grid-cols-[1.25rem_minmax(0,1fr)_3.75rem] sm:grid-cols-[1.25rem_minmax(0,1fr)_minmax(2.5rem,7.5rem)_3.75rem] items-center gap-3 rounded-[10px] px-2.5 text-ui transition-colors hover:bg-[color:var(--aqt-overlay-3)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[color:var(--aqt-teal)]"
              >
                <span className="text-center text-caption font-semibold tabular-nums text-[color:var(--aqt-fg-faint)]">{index + 1}</span>
                <PersonLabel display={canonicalDisplay(player.name)} className="font-semibold text-[color:var(--aqt-fg)]" />
                <span aria-hidden className="block h-1 overflow-hidden rounded-full bg-[color:var(--aqt-overlay-3)] max-sm:hidden">
                  <span className="block h-full rounded-full bg-[color:var(--aqt-teal)]" style={{ width: `${(player.value / leader) * 100}%` }} />
                </span>
                <span className="whitespace-nowrap text-right font-semibold tabular-nums text-[color:var(--aqt-fg)]">
                  {board.value === "wins"
                    ? `${format.number(player.value)}×`
                    : format.number(player.value, { style: "percent", maximumFractionDigits: 0 })}
                </span>
              </Link>
            </li>
          ))}
        </ol>
      )}
    </CardSurface>
  );
}

/** One board while it loads. */
export function PlayerBoardSkeleton() {
  return <Skeleton className="h-[26rem] w-full rounded-xl" />;
}
