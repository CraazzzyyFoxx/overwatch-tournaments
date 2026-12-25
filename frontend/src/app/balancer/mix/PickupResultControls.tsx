"use client";

import { useTranslations } from "next-intl";

import { teamAccent } from "@/app/balancer/mix/pickup-chrome";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { StatusDot } from "@craazzzyyfoxx/admin-kit/ui/status-dot";
import { cn } from "@/lib/utils";
import type { CustomGameOutcome } from "@/services/custom-game.service";

type PickupResultControlsProps = {
  /** How many teams the open balance produced — one win button each. */
  teamCount: number;
  /** The teams' names by position: the host's overrides, or the numbered defaults. */
  teamNames: readonly string[];
  saving: boolean;
  /** The host's configured rank-adjustment-per-win, shown on the win buttons; `null`/`0` hides it. */
  pointsPerWin?: number | null;
  /** The 32px row of a lobby's card (its container is `lobby`); the room gives the result its full height. */
  compact?: boolean;
  onRecord: (outcome: CustomGameOutcome) => void;
};

/**
 * Recording who won one match of a mix — repeatable, does not close it.
 *
 * Laid out as the matchup's footer: a three-column grid whose outer cells
 * mirror the two team columns above it (same `1fr | seam | 1fr` shape as
 * `VariantView`), so "Wolves win" sits under Wolves and Draw sits under the
 * seam. A host records the result by clicking under the team they were just
 * reading out, and the row stays out of the captured card so the shared
 * screenshot carries no buttons.
 *
 * A click adds the match to the permanent history straight away and the
 * controls go right back to their resting state -- there is nothing to stay
 * "pressed", so several matches can be logged back to back. The caller only
 * renders this for a writer of an open mix; a viewer or a closed mix reads the
 * history instead of three dead buttons.
 */
export function PickupResultControls({
  teamCount,
  teamNames,
  saving,
  pointsPerWin,
  compact = false,
  onRecord
}: Readonly<PickupResultControlsProps>) {
  const t = useTranslations("mixes.room");
  const size = compact ? "sm" : "lg";
  // A recorded match is always two-sided (`record_outcome` refuses anything
  // else, and the mix solver only ever produces two teams), so the winner is
  // exactly 1, 2 or a draw -- the same shape the server stores.
  const teams = Array.from({ length: Math.min(teamCount, 2) }, (_, index) => ({
    index,
    label: t("teamWin", { team: teamNames[index] }),
    winner: (index === 0 ? 1 : 2) as 1 | 2
  }));

  // On a phone-wide card the two names need the whole button: the dot and the points give way, and Draw drops a line.
  const roomy = compact && "@max-md/lobby:hidden";
  const points = pointsPerWin ? (
    <span className={cn("text-[0.9em] tabular-nums opacity-70", roomy)}> +{pointsPerWin}</span>
  ) : null;

  const teamButton = (team: (typeof teams)[number]) => {
    const accent = teamAccent(team.index);
    return (
      <Button
        key={team.index}
        type="button"
        variant="outline"
        size={size}
        disabled={saving}
        onClick={() => onRecord({ winner: team.winner })}
        className={cn("w-full px-3", compact && "@max-md/lobby:h-10", accent.win)}
      >
        <StatusDot className={cn("inline-block size-2", accent.bar, roomy)} />
        <span className="truncate">{team.label}</span>
        {/* A draw never adjusts ranks, so it never earns the hint. The leading
            space is collapsed by flex but keeps the accessible name readable. */}
        {points}
      </Button>
    );
  };

  return (
    // Draw sits on the seam between the two teams, each win under its own team.
    <div
      className={cn(
        "grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center",
        compact ? "gap-2 @max-md/lobby:grid-cols-2" : "gap-3"
      )}
    >
      {teams[0] ? teamButton(teams[0]) : <span />}
      {/* Draw: the neutral `subtle` fill, as solid as the two win buttons, so the row reads as one control. */}
      <Button
        type="button"
        variant="outline"
        size={size}
        disabled={saving}
        onClick={() => onRecord({ winner: null })}
        className={cn("min-w-16 px-3", compact && "@max-md/lobby:order-last @max-md/lobby:col-span-2")}
      >
        {t("draw")}
      </Button>
      {teams[1] ? teamButton(teams[1]) : <span />}
    </div>
  );
}
