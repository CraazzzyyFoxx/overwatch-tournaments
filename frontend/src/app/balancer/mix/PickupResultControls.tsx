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
  onRecord
}: Readonly<PickupResultControlsProps>) {
  const t = useTranslations("mixes.room");
  // A recorded match is always two-sided (`record_outcome` refuses anything
  // else, and the mix solver only ever produces two teams), so the winner is
  // exactly 1, 2 or a draw -- the same shape the server stores.
  const teams = Array.from({ length: Math.min(teamCount, 2) }, (_, index) => ({
    index,
    label: t("teamWin", { team: teamNames[index] }),
    winner: (index === 0 ? 1 : 2) as 1 | 2
  }));

  // Where the row is narrow, on the card and in the room alike, the two names need the whole button: the dot and the
  // points give way first, then Draw drops a line.
  const roomy = "@max-md/result:hidden";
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
        size="lg"
        disabled={saving}
        onClick={() => onRecord({ winner: team.winner })}
        // Two teams differ by the end of their names, so on a phone the name takes a second line instead of an ellipsis.
        className={cn("h-auto min-h-10 w-full px-3 py-1.5 whitespace-normal", accent.win)}
      >
        <StatusDot className={cn("inline-block size-2", accent.bar, roomy)} />
        <span className="line-clamp-2 min-w-0 break-words">{team.label}</span>
        {/* A draw never adjusts ranks, so it never earns the hint. The leading
            space is collapsed by flex but keeps the accessible name readable. */}
        {points}
      </Button>
    );
  };

  return (
    // Draw sits on the seam between the two teams, each win under its own team.
    <div className="@container/result w-full">
      <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] gap-3 @max-sm/result:grid-cols-2 @max-sm/result:gap-2">
        {teams[0] ? teamButton(teams[0]) : <span />}
        {/* Draw: the neutral `subtle` fill, as solid as the two win buttons, so the row reads as one control. */}
        <Button
          type="button"
          variant="outline"
          size="lg"
          disabled={saving}
          onClick={() => onRecord({ winner: null })}
          className="h-auto min-h-10 min-w-16 px-3 @max-sm/result:order-last @max-sm/result:col-span-2"
        >
          {t("draw")}
        </Button>
        {teams[1] ? teamButton(teams[1]) : <span />}
      </div>
    </div>
  );
}
