"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";

import { useDraftFeasibilityQuery } from "@/hooks/useDraftData";
import type { DraftGating } from "@/lib/draft/logic";
import type { DraftBoard } from "@/types/draft.types";

interface RoomBannerProps {
  board: DraftBoard;
  gating: DraftGating;
}

const BLOCKED_REASONS = ["role_shortage", "order_recalculated"] as const;
type BlockedReason = (typeof BLOCKED_REASONS)[number];

function blockedReasonKey(reason: string): BlockedReason | "other" {
  return (BLOCKED_REASONS as readonly string[]).includes(reason) ? (reason as BlockedReason) : "other";
}

/** One line under the stage for the states that change what anyone in the room can do. */
export function RoomBanner({ board, gating }: Readonly<RoomBannerProps>) {
  const t = useTranslations("draftRedesign");
  const { session } = board;
  const paused = session.status === "paused";
  const feasibility = useDraftFeasibilityQuery(session.id, gating.isAdmin).data ?? null;
  let color = "var(--aqt-amber)";
  let text: string | null = null;
  let adminLink = false;
  // The stage says it is paused; the line is for whoever hears the room.
  let heardOnly = false;

  if (session.blocked_reason != null && (paused || session.status === "live")) {
    color = "var(--aqt-rose)";
    text = t(`shell.banner.blocked.${blockedReasonKey(session.blocked_reason)}`);
    adminLink = gating.isAdmin;
  } else if (feasibility?.is_feasible === false && session.status !== "completed" && session.status !== "cancelled") {
    // Decides whether this draft can still finish; the fix lives on the setup page.
    color = "var(--aqt-rose)";
    text = t("admin.infeasible");
    adminLink = true;
  } else if (paused) {
    heardOnly = true;
    // Each seat gets the line that concerns it: only an organizer can resume.
    text = gating.isCaptain
      ? t("shell.banner.pausedCaptain")
      : gating.isAdmin
        ? t("shell.banner.pausedAdmin")
        : t("shell.banner.pausedSpectator");
  } else if (session.status === "setup" || session.status === "ready") {
    color = "var(--aqt-fg-muted)";
    // Everyone else reads it on the stage; an organizer also gets the way to the setup.
    text = gating.isAdmin ? t("shell.banner.notStartedAdmin") : null;
    adminLink = gating.isAdmin;
  } else if (session.status === "cancelled") {
    color = "var(--aqt-status-finished)";
    text = t("shell.banner.cancelled");
  }
  // The tint and border keep the state hue; rose TEXT needs its lighter twin to
  // read as a label on that tint.
  const textColor = color === "var(--aqt-rose)" ? "var(--aqt-rose-text)" : color;

  // The region stays mounted so a state that appears later is announced.
  return (
    <div role="status" aria-live="polite" className={text == null || heardOnly ? "sr-only" : undefined}>
      {text != null && (
        <p
          className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg border px-3 py-2 text-body font-medium"
          style={{
            color: textColor,
            borderColor: `color-mix(in srgb, ${color} 35%, transparent)`,
            background: `color-mix(in srgb, ${color} 10%, transparent)`
          }}
        >
          <span>{text}</span>
          {adminLink && session.tournament_id != null && (
            <Link
              href={`/admin/tournaments/${session.tournament_id}/teams/draft`}
              className="inline-flex min-h-11 items-center rounded-sm underline underline-offset-2 outline-hidden focus-visible:ring-2 focus-visible:ring-[color:var(--aqt-teal)] sm:min-h-0"
            >
              {t("shell.banner.blockedAdminLink")}
            </Link>
          )}
        </p>
      )}
    </div>
  );
}
