"use client";

import { ArrowRight } from "lucide-react";
import { useTranslations } from "next-intl";
import { useMemo, useRef, useState } from "react";

import PlayerRoleIcon from "@/components/PlayerRoleIcon";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { useDraftLayerPad } from "@/hooks/useDraftLayerPad";
import { usePickCountdown } from "@/hooks/usePickCountdown";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { pickHistory, type TeamView } from "@/lib/draft/room-model";
import { PersonLabel } from "@/components/PlayerName";
import { showsRoles, type RoleOntology } from "@/lib/roster/ontology";
import { roleOf } from "@/lib/roster/role-ref";
import type { DraftBoard, DraftPick } from "@/types/draft.types";

interface DraftQueueProps {
  board: DraftBoard;
  teamViews: ReadonlyMap<number, TeamView>;
  /** `remainingPicks(board)`, the one on the clock first. */
  remaining: readonly DraftPick[];
  myTeamId: number | null;
  clockColor: string;
  /** The session owner's role dictionary: names and glyphs of the roles a team still needs. */
  ontology: RoleOntology | null;
}

const UPCOMING_COUNT = 10;
const HISTORY_COUNT = 12;

const headingClass =
  "m-0 flex items-center gap-2 px-[18px] pb-2 text-caption font-semibold text-[color:var(--aqt-fg-muted)]";

export function DraftQueue({ board, teamViews, remaining, myTeamId, clockColor, ontology }: Readonly<DraftQueueProps>) {
  const t = useTranslations("draftRedesign");
  const slotLabel = useSlotLabel(ontology);
  const named = showsRoles(ontology);
  const [showAll, setShowAll] = useState(false);
  const scrollRef = useRef<HTMLDivElement>(null);
  useDraftLayerPad(scrollRef);
  const countdown = usePickCountdown(board.current_pick, board.session.status === "paused");
  const history = useMemo(() => pickHistory(board), [board]);
  const playerById = useMemo(() => new Map(board.players.map((player) => [player.id, player])), [board.players]);
  const shownHistory = showAll ? history : history.slice(0, HISTORY_COUNT);

  return (
    <div
      ref={scrollRef}
      className="relative min-h-0 flex-1 overflow-y-auto border-t border-[color:var(--aqt-border)] pb-[var(--draft-layer-h,0px)] xl:pb-14 [scrollbar-gutter:stable]"
    >
      <h3 className={`${headingClass} pt-4`}>{t("teams.queue.upcoming")}</h3>
      {remaining.length === 0 && (
        <p className="px-[18px] py-3 text-body text-[color:var(--aqt-fg-muted)]">{t("teams.queue.empty")}</p>
      )}
      <ol>
        {remaining.slice(0, UPCOMING_COUNT).map((pick, index) => {
          const view = teamViews.get(pick.draft_team_id);
          const mine = pick.draft_team_id === myTeamId;
          const isCur = pick.status === "on_clock";
          // A flex slot seats any role, so it reads as "any role" rather than a list of three.
          const needs = view
            ? [
                ...(named ? [...view.openRoles.keys()].map((role) => slotLabel(role)) : []),
                ...(view.openFlex > 0 ? [t("teams.anyRole")] : [])
              ]
            : [];
          const name = view?.team.name ?? t("unknownTeam");
          return (
            <li
              key={pick.id}
              className="grid grid-cols-[52px_minmax(0,1fr)_auto] items-center gap-3 border-b border-[color:var(--aqt-border)] px-[18px] py-2.5"
              style={{
                // The on-clock row borrows the clock's colour, whatever it is.
                background: isCur ? `color-mix(in srgb, ${clockColor} 8%, transparent)` : "transparent",
                boxShadow: isCur
                  ? `inset 3px 0 0 ${clockColor}`
                  : mine
                    ? "inset 3px 0 0 color-mix(in srgb, var(--aqt-teal) 50%, transparent)"
                    : "none"
              }}
            >
              <span className="text-body font-semibold tabular-nums text-[color:var(--aqt-fg-faint)]">
                {t("teams.pickNo", { n: pick.overall_no })}
              </span>
              <div className="min-w-0">
                <div className="truncate text-ui font-semibold" title={name}>
                  {mine ? t("teams.mineName", { name }) : name}
                </div>
                <div className="truncate text-caption text-[color:var(--aqt-fg-muted)]">
                  {t("teams.queue.sub", { round: pick.round_no, needs: needs.length > 0 ? needs.join(", ") : "—" })}
                </div>
              </div>
              <span
                className="whitespace-nowrap text-body font-semibold tabular-nums"
                style={{
                  color: isCur ? clockColor : mine ? "var(--aqt-teal)" : "var(--aqt-fg-muted)"
                }}
              >
                {isCur ? (countdown.text ?? t("teams.queue.now")) : index === 0 ? t("teams.queue.first") : t("teams.queue.in", { n: index })}
              </span>
            </li>
          );
        })}
      </ol>

      <h3 className={`${headingClass} pt-5`}>
        {t("teams.history.title")}
        <span className="tabular-nums">{history.length}</span>
      </h3>
      {history.length === 0 && (
        <p className="px-[18px] py-3 text-body text-[color:var(--aqt-fg-muted)]">{t("teams.history.empty")}</p>
      )}
      <ol>
        {shownHistory.map((pick) => {
          const player = pick.picked_player_id == null ? null : playerById.get(pick.picked_player_id);
          const label = player ? <PersonLabel display={player.display} tag="hidden" /> : "—";
          return (
            <li
              key={pick.id}
              className="grid grid-cols-[52px_minmax(0,1fr)_auto] items-center gap-3 border-b border-[color:var(--aqt-border)] px-[18px] py-[9px]"
            >
              <span className="text-body tabular-nums text-[color:var(--aqt-fg-faint)]">
                {t("teams.pickNo", { n: pick.overall_no })}
              </span>
              <div className="flex min-w-0 items-center gap-[7px] text-body">
                <span className="max-w-[45%] truncate text-[color:var(--aqt-fg-muted)]">
                  {teamViews.get(pick.draft_team_id)?.team.name ?? t("unknownTeam")}
                </span>
                <ArrowRight aria-hidden className="h-[13px] w-[13px] flex-none text-[color:var(--aqt-fg-faint)]" />
                <span className="min-w-0 truncate font-semibold">{label}</span>
                {pick.target_role && named && (
                  <span className="flex-none" title={slotLabel(roleOf(pick.target_role))}>
                    <PlayerRoleIcon role={roleOf(pick.target_role)} ontology={ontology} size={18} />
                  </span>
                )}
              </div>
              <span className="flex gap-1">
                {pick.is_autopick && (
                  <PickBadge title={t("teams.history.autoTitle")} tone="var(--aqt-fg-muted)">
                    {t("badge.auto")}
                  </PickBadge>
                )}
                {pick.is_admin_override && (
                  <PickBadge title={t("teams.history.overrideTitle")} tone="var(--aqt-amber)">
                    {t("badge.override")}
                  </PickBadge>
                )}
                {pick.overtime_started_at != null && (
                  <PickBadge title={t("teams.history.overtimeTitle")} tone="var(--aqt-live)">
                    {t("badge.overtime")}
                  </PickBadge>
                )}
              </span>
            </li>
          );
        })}
      </ol>
      {history.length > HISTORY_COUNT && (
        <div className="px-[18px] py-3 text-body">
          <Button
            type="button"
            variant="link"
            size="inline"
            aria-expanded={showAll}
            onClick={() => setShowAll((value) => !value)}
            className="text-[color:var(--aqt-teal)] max-sm:min-h-11"
          >
            {showAll ? t("teams.history.collapse") : t("teams.history.showAll", { count: history.length })}
          </Button>
        </div>
      )}
    </div>
  );
}

/** How a resolved pick was made when it was not simply the captain choosing in time. */
function PickBadge({ title, tone, children }: Readonly<{ title: string; tone: string; children: string }>) {
  return (
    <span
      title={title}
      className="rounded px-1.5 py-px text-label font-semibold [background:var(--aqt-overlay-3)]"
      style={{ color: tone }}
    >
      {children}
    </span>
  );
}
