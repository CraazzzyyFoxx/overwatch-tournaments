"use client";

import { useState } from "react";
import { Repeat2 } from "lucide-react";
import { useTranslations } from "next-intl";

import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { cn } from "@/lib/utils";
import type {
  PickBanDisputeState,
  PickBanKind,
  PickBanResolvedStep,
  PickBanSubmission
} from "@/types/tournament.types";

import { duplicateItemIds, type PickBanSeat } from "./pick-ban-model";
import type { PickBanItemLike } from "./PickBanGrid";
import { PickBanItemThumb } from "./PickBanItemThumb";

/** Slot 1 is teal, every other seat rose. */
const seatAccent = (slot: number) =>
  slot === 1 ? "text-[color:var(--aqt-teal)]" : "text-[color:var(--aqt-rose)]";

/**
 * What a blind step turned out to be, once both sides locked.
 *
 * Both columns are shown side by side because a blind step is the one place in
 * the room where a captain has never seen the opponent's choice before — and
 * because duplicates MERGE: when both sides ban the same hero the board holds
 * one banned entry, so without a "matched" mark one side appears to have spent
 * a ban that never shows up anywhere.
 *
 * The dispute button rides along: reopening is only ever about a step that has
 * just been revealed, and `dispute.available` is already the server's full
 * answer on whether this viewer may (enabled, attempts left, nothing played on
 * top of it).
 */
export function PickBanRevealPanel({
  kind,
  step,
  submissions,
  itemsById,
  seats,
  targetName,
  dispute,
  disputing,
  onDispute
}: Readonly<{
  kind: PickBanKind;
  step: PickBanResolvedStep;
  /** The step's current-attempt submissions (`stepSubmissions`). */
  submissions: PickBanSubmission[];
  itemsById: Record<number, PickBanItemLike | undefined>;
  /** The step's participations as the room names them. */
  seats: PickBanSeat[];
  targetName: (playerId: number) => string | null;
  dispute: PickBanDisputeState;
  disputing: boolean;
  onDispute: () => void;
}>) {
  const t = useTranslations("pickBan.room");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const duplicates = duplicateItemIds(submissions);
  const acting = step.actors
    .filter((actor): actor is number => actor !== null)
    .flatMap((teamId) => seats.find((seat) => seat.id === teamId) ?? []);
  const canDispute = dispute.available && dispute.step_index === step.index;

  return (
    <section
      data-pick-ban-reveal={step.index}
      className="rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)] px-5 py-4"
    >
      <div className="flex min-h-8 flex-wrap items-center gap-x-3 gap-y-2">
        <h2 className="font-display text-title font-bold">{t("reveal.title")}</h2>
        {duplicates.size > 0 ? (
          <span className="text-caption text-[color:var(--aqt-amber)]">
            {t("reveal.matchedCount", { count: duplicates.size })}
          </span>
        ) : null}
        {canDispute ? (
          <Button
            size="sm"
            variant="outline"
            className="ms-auto"
            disabled={disputing}
            onClick={() => setConfirmOpen(true)}
          >
            {disputing ? <Spinner /> : <Repeat2 aria-hidden />}
            {t("dispute.button", { used: dispute.attempts_used, max: dispute.max })}
          </Button>
        ) : null}
      </div>

      <div className="mt-3 grid items-start gap-x-8 gap-y-4 sm:grid-cols-2">
        {acting.map((seat) => {
          const items =
            submissions.find((submission) => submission.encounter_team_id === seat.id)?.items ?? [];
          return (
            <div key={seat.id} data-reveal-team={seat.id} className="flex min-w-0 flex-col gap-2">
              <span className={cn("text-body font-semibold", seatAccent(seat.slot))}>{seat.name}</span>
              {items.length === 0 ? (
                <span className="text-caption text-[color:var(--aqt-fg-dim)]">{t("reveal.none")}</span>
              ) : (
                <ul className="flex flex-col gap-2.5">
                  {items.map((item, index) => {
                    const name =
                      itemsById[item.item_id]?.name ?? t(`${kind}.itemNumber`, { id: item.item_id });
                    const forPlayer =
                      item.target_player_id != null ? targetName(item.target_player_id) : null;
                    const matched = duplicates.has(item.item_id);
                    return (
                      <li
                        key={`${item.item_id}-${index}`}
                        data-reveal-item={item.item_id}
                        data-matched={matched ? "true" : undefined}
                        className="flex min-w-0 items-center gap-3"
                      >
                        <PickBanItemThumb
                          kind={kind}
                          item={itemsById[item.item_id]}
                          name={name}
                          size={32}
                          mark={step.action === "ban" || step.action === "protect" ? step.action : undefined}
                        />
                        <span className="min-w-0 truncate text-body font-medium">{name}</span>
                        {forPlayer != null ? (
                          <span className="min-w-0 truncate text-caption text-[color:var(--aqt-fg-muted)]">
                            {t("draft.forPlayer", { player: forPlayer })}
                          </span>
                        ) : null}
                        {matched ? (
                          <span className="ms-auto shrink-0 text-caption text-[color:var(--aqt-amber)]">
                            {t("reveal.matched")}
                          </span>
                        ) : null}
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
          );
        })}
      </div>

      <ConfirmDialog
        open={confirmOpen}
        onOpenChange={setConfirmOpen}
        intent={{
          title: t("dispute.confirmTitle"),
          description: t("dispute.confirmHint"),
          confirmLabel: t("dispute.confirmAction"),
          tone: "danger"
        }}
        pending={disputing}
        onConfirm={() => {
          setConfirmOpen(false);
          onDispute();
        }}
      />
    </section>
  );
}
