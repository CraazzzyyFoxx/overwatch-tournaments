"use client";

import { useTranslations } from "next-intl";

import { floatingGlassClass } from "@/components/ui/dock";
import { Separator } from "@/components/ui/separator";
import { cn } from "@/lib/utils";
import { usePickCountdown } from "@/hooks/usePickCountdown";
import type { DraftGating } from "@/lib/draft/logic";
import { turnsUntil, type TeamView } from "@/lib/draft/room-model";
import { splitHandle } from "@/lib/player";
import type { DraftBoard } from "@/types/draft.types";

/** The acting team is the viewer's own and it is on the clock. */
export function isMyTurnFor(gating: DraftGating, actingTeam: TeamView | null): boolean {
  return gating.isMyPick && actingTeam != null && actingTeam.team.id === gating.myTeamId;
}

export function clockColor(board: DraftBoard, overtime: boolean): string {
  const status = board.session.status;
  if (status === "completed" || status === "cancelled") return "var(--aqt-status-finished)";
  if (status === "paused") return "var(--aqt-amber)";
  if (overtime) return "var(--aqt-rose)";
  return "var(--aqt-teal)";
}

/** Teal while the viewer is on the clock, amber while an organizer is replacing a captain's pick. */
export function actionBorder(board: DraftBoard, myTurn: boolean, overrideMode: boolean): string {
  if (myTurn && board.session.status !== "paused") return "var(--aqt-teal)";
  if (overrideMode) return "color-mix(in srgb, var(--aqt-amber) 60%, transparent)";
  return "var(--aqt-border-2)";
}

interface PickPillProps {
  board: DraftBoard;
  gating: DraftGating;
  actingTeam: TeamView | null;
  overrideMode: boolean;
  /** Whom the autopick would take from me; `null` when it is not my turn. */
  autopickName: string | null;
}

/**
 * Whose turn it is and the clock, once the stage has scrolled away: a bar along the foot of a phone, a pill over the
 * page on anything wider.
 */
export function PickPill({ board, gating, actingTeam, overrideMode, autopickName }: Readonly<PickPillProps>) {
  const t = useTranslations("draftRedesign");
  const pick = board.current_pick;
  const paused = board.session.status === "paused";
  const countdown = usePickCountdown(pick, paused);

  if (!actingTeam) return null;

  const myTurn = isMyTurnFor(gating, actingTeam);
  const clockTeam = board.teams.find((team) => team.id === pick?.draft_team_id) ?? null;
  const myIn = gating.myTeamId != null ? turnsUntil(board, gating.myTeamId) : null;
  const clockTeamName = splitHandle(clockTeam?.name ?? "—").name;

  const label = overrideMode
    ? t("island.pill.override", { team: splitHandle(actingTeam.team.name).name })
    : myTurn
      ? t("yourTurn")
      : myIn != null && myIn > 0
        ? t("island.pill.turnMineIn", { team: clockTeamName, n: myIn })
        : t("island.pill.turn", { team: clockTeamName });
  const color = clockColor(board, countdown.overtime);
  const total = countdown.overtime ? board.session.overtime_seconds : board.session.pick_time_seconds;
  const left = countdown.ms == null || total <= 0 ? 0 : Math.min(1, countdown.ms / (total * 1000));
  return (
    <div
      role="status"
      className={cn(
        floatingGlassClass,
        "relative mx-auto flex h-12 w-fit max-w-full items-center gap-3 overflow-hidden whitespace-nowrap px-5",
        "max-sm:h-auto max-sm:min-h-14.5 max-sm:w-full max-sm:gap-3.5 max-sm:rounded-none max-sm:border-x-0 max-sm:border-b-0 max-sm:bg-[color:var(--aqt-card)] max-sm:px-4 max-sm:pb-[env(safe-area-inset-bottom)]"
      )}
      style={{ borderColor: actionBorder(board, myTurn, overrideMode) }}
    >
      <span aria-hidden className="absolute start-0 top-0 h-0.75 sm:hidden" style={{ width: `${left * 100}%`, background: color }} />
      {/* Ticks every second: kept out of the live region so it is not announced on each tick. */}
      <span
        aria-hidden
        className="font-display text-title font-bold tabular-nums max-sm:text-headline"
        style={{ color }}
      >
        {countdown.text ?? "—"}
      </span>
      <Separator orientation="vertical" className="h-[22px] bg-[color:var(--aqt-border-2)] max-sm:hidden" />
      <span className="grid min-w-0">
        <span
          className="truncate text-ui font-semibold"
          style={{
            color: overrideMode ? "var(--aqt-amber)" : myTurn ? "var(--aqt-teal)" : "var(--aqt-fg-muted)"
          }}
        >
          {label}
        </span>
        {myTurn && !paused && autopickName ? (
          <span className="truncate text-label text-[color:var(--aqt-fg-muted)] sm:hidden">
            {t("island.pill.autopick", { player: autopickName })}
          </span>
        ) : null}
      </span>
    </div>
  );
}
