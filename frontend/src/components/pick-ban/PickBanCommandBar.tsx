"use client";

import { type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Ban, EyeOff, PauseCircle, Shield } from "lucide-react";
import { useTranslations } from "next-intl";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { OverlayBar } from "@/components/ui/overlay-bar";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { cn } from "@/lib/utils";
import type { PickBanAction, PickBanKind, PickBanState } from "@/types/tournament.types";

import { memberName, stepDeadlineMs, stepSummary } from "./pick-ban-model";
import { PickBanCountdown } from "./PickBanCountdown";
import type { PickBanItemLike } from "./PickBanGrid";
import { PickBanItemThumb } from "./PickBanItemThumb";

interface PickBanCommandBarProps {
  state: PickBanState;
  /** A dialog's footer: it takes the commit control alone, and no bar floats over the page. Null until it mounts. */
  footer?: HTMLElement | null;
  className?: string;
  teamName: (teamId: number) => string;
  /**
   * The viewer's own pending action on an OPEN step, or null — on a blind step
   * nothing is confirmed here (`draft` takes this slot), and a spectator never
   * has one.
   */
  captainAction: PickBanAction | null;
  /** The viewer's blind-step draft tray, shown where the confirmation goes. */
  draft?: ReactNode;
  /** The viewer still has to fill/lock that draft — the bar reads "your turn". */
  draftOpen?: boolean;
  kind: PickBanKind;
  /** The catalog item's id — or, on a `side_pick` step, the chosen side's index (0 is a choice). */
  selectedItemId: number | null;
  /** The item's name, or the chosen side's label. */
  selectedItemName: string | null;
  /** Catalog entry behind `selectedItemId` — the confirmation shows its art, not just its name. A side has none. */
  selectedItem: PickBanItemLike | undefined;
  pending: boolean;
  /** The player a member pick is made for; null on a team step. */
  forMember?: string | null;
  /** Why the viewer has nothing to confirm yet (tap a player first; the captains pick), where the confirm goes. */
  hint?: string | null;
  onConfirm: (itemId: number) => void;
  onCancel: () => void;
}

/**
 * The bar every viewer of the room keeps in sight: the clock and whose turn it is, and on their own turn the viewer's
 * commit control: the ban/pick/protect confirmation on an OPEN step, the draft tray and its Lock on a BLIND one.
 *
 * A step can put BOTH captains on the clock at once, and `acting_team_ids` is exactly the ones that have not locked,
 * so the line shrinks from "both teams" to "waiting for X" on its own as the first side finishes.
 */
export function PickBanCommandBar({
  state,
  footer,
  className,
  teamName,
  captainAction,
  draft,
  draftOpen = false,
  kind,
  selectedItemId,
  selectedItemName,
  selectedItem,
  pending,
  forMember = null,
  hint = null,
  onConfirm,
  onCancel
}: Readonly<PickBanCommandBarProps>) {
  const t = useTranslations("pickBan.room");
  const deadline = stepDeadlineMs(state);
  const step = state.current_step;
  const summary = step != null ? stepSummary(step) : null;
  const acting = state.acting_team_ids;
  const paused = state.session?.paused_at != null;
  const yourTurn = !paused && (captainAction != null || draftOpen);

  // A member step is a list of players, not one team: say who still picks. A free-order pick is the team's turn, for
  // whichever of them it names.
  const pickers =
    step?.member != null && step.member !== "any"
      ? state.acting_member_ids.map((id) => memberName(state.members, id))
      : [];
  // The pause outranks whose turn it is: nobody may act until an organizer
  // lifts it, and the bar is the one surface every viewer of the room sees.
  const turnBanner = paused
    ? t("pausedBanner")
    : state.is_complete
      ? t("completedBanner")
      : summary == null
        ? null
        : summary.system
          ? t("deciderResolving")
          : pickers.length > 0
            ? t("turnMembers", { names: pickers.join(", ") })
            : acting.length === 0
              ? t("turnRevealing")
              : acting.length > 1
                ? t("turnBoth", { action: t(`action.${summary.action}`) })
                : t("turn", {
                    team: teamName(acting[0]),
                    action: t(`action.${summary.action}`)
                  });

  // Nothing chosen yet: the button names the action alone.
  const item = selectedItemName ?? "";
  const confirmLabel = (
    captainAction === "pick" && forMember != null && selectedItemName != null
      ? t("captain.confirmPickFor", { item, member: forMember })
      : captainAction === "ban"
        ? t("captain.confirmBan", { item })
        : captainAction === "protect"
          ? t("captain.confirmProtect", { item })
          : captainAction === "side_pick" && selectedItemName != null
            ? t("captain.confirmSide", { side: item })
            : t("captain.confirmPick", { item })
  ).trim();
  const sidePick = captainAction === "side_pick";

  // A pick made for a player keeps saying for whom until the hero is chosen; the button says it after.
  const chosen =
    selectedItemName ??
    (forMember != null ? turnBanner : t(sidePick ? "captain.chooseSideHint" : "captain.selectHint"));

  const commit =
    captainAction != null ? (
      // A phone's bar gives the height back until there is something to confirm; a dialog's footer never changes its.
      <div
        className={cn(
          "flex min-w-0 grow items-center gap-2 sm:grow-0",
          footer === undefined && selectedItemId == null && "max-sm:hidden"
        )}
      >
        {selectedItemId != null ? (
          <Button variant="ghost" disabled={pending} onClick={onCancel}>
            {t("captain.cancel")}
          </Button>
        ) : null}
        <Button
          size="lg"
          className="min-w-0 flex-1"
          variant={captainAction === "ban" ? "destructive" : "default"}
          disabled={selectedItemId == null || pending}
          onClick={() => {
            if (selectedItemId != null) onConfirm(selectedItemId);
          }}
        >
          {pending ? (
            <Spinner />
          ) : captainAction === "ban" ? (
            <Ban aria-hidden />
          ) : captainAction === "protect" ? (
            <Shield aria-hidden />
          ) : null}
          {/* Truncated, not overflowing the phone's bar: a hero and a player name can be long. */}
          <span className="min-w-0 truncate">{pending ? t("captain.sending") : confirmLabel}</span>
        </Button>
      </div>
    ) : draft != null ? (
      draft
    ) : hint != null ? (
      <p className="text-caption text-[color:var(--aqt-fg-muted)]">{hint}</p>
    ) : null;

  if (footer !== undefined) return footer && createPortal(commit, footer);

  return (
    <OverlayBar
      tone={yourTurn ? "accent" : "neutral"}
      ariaLabel={t("commandBar")}
      className={cn("max-w-5xl", className)}
    >
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5 lg:flex-nowrap">
        <div className="flex min-w-0 flex-1 basis-60 items-center gap-3.5">
          {deadline != null && step?.timer_seconds != null ? (
            <PickBanCountdown deadline={deadline} totalSeconds={step.timer_seconds} />
          ) : null}
          {captainAction != null && selectedItemName != null && !sidePick ? (
            <PickBanItemThumb kind={kind} item={selectedItem} name={selectedItemName} size={40} />
          ) : null}
          <div className="min-w-0">
            {yourTurn && !draftOpen ? (
              <p className="text-caption font-semibold text-[color:var(--aqt-teal)]">{t("captain.yourTurn")}</p>
            ) : null}
            <p className="flex min-w-0 items-center gap-1.5 text-body font-medium">
              {paused ? (
                <PauseCircle className="size-4 shrink-0 text-[color:var(--aqt-amber)]" aria-hidden />
              ) : summary?.blind && !state.is_complete ? (
                <EyeOff className="size-4 shrink-0 text-[color:var(--aqt-teal)]" aria-hidden />
              ) : null}
              {/* On their own turn the captain reads what they are about to take, not whose turn it is. */}
              <span className="min-w-0 truncate">
                {captainAction != null ? chosen : draftOpen ? t("draft.title") : turnBanner}
              </span>
            </p>
          </div>
        </div>
        {commit}
      </div>
    </OverlayBar>
  );
}
