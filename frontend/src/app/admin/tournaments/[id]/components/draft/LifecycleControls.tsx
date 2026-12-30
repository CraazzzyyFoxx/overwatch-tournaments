"use client";

import { useId, useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import draftService from "@/services/draft.service";
import type { DraftBoard, DraftPick } from "@/types/draft.types";
import { teamNameOf, useMovedOn } from "@/components/draft/useMovedOn";
import { useDraftMutations } from "@/hooks/useDraftData";
import { lastResolvedPick } from "@/lib/draft/room-model";

interface LifecycleControlsProps {
  tournamentId: number;
  formationNodeId: number;
  board: DraftBoard;
  /** The server refuses to resume while no feasible role assignment remains. */
  resumeBlocked?: boolean;
}

type ConfirmedAction = "rollback" | "cancel" | "export" | "autopick";

/**
 * The control room's lifecycle actions: pause and resume fire at once (both
 * are reversible); the ones that END or REWIND a session sit behind a confirm.
 *
 * Extra time and override steer a pick in flight and stay in the draft room's
 * admin dock, where the board they act on is visible.
 */
export function LifecycleControls({
  tournamentId,
  formationNodeId,
  board,
  resumeBlocked = false
}: Readonly<LifecycleControlsProps>) {
  const t = useTranslations("draftAdmin.controlRoom");
  const tDraft = useTranslations("draftAdmin");
  const tCommon = useTranslations("common");
  const tBanner = useTranslations("draftRedesign.shell.banner");
  const resumeReasonId = useId();
  const mutations = useDraftMutations(
    tournamentQueryKeys.draftBoard(tournamentId, formationNodeId)
  );
  const [confirming, setConfirming] = useState<{ action: ConfirmedAction; pick: DraftPick | null } | null>(null);
  const confirmedAction = confirming?.action ?? null;
  const movedOn = useMovedOn(board);
  const session = board.session;
  const queryClient = useQueryClient();
  const exportMutation = useMutation({
    meta: { errorTitle: tDraft("exportFailed") },
    mutationFn: () => draftService.exportDraft(tournamentId, session.id),
    onSettled: () => queryClient.invalidateQueries({
        queryKey: tournamentQueryKeys.draftBoard(tournamentId, formationNodeId)
      }),
  });
  const currentPick = board.current_pick;
  const lastPick = lastResolvedPick(board);
  const pending = mutations.lifecycle.isPending || mutations.autopick.isPending || exportMutation.isPending;
  // The autopick and the rollback are about the pick they were opened on. Their own answer moves the board too.
  const refusal = pending
    ? null
    : (movedOn(confirmedAction === "rollback" ? "rollback" : "turn", confirming?.pick) ??
      (confirmedAction === "autopick" && session.status === "paused" ? tBanner("pausedAdmin") : null));

  const toggleClock = () => {
    const action = session.status === "paused" ? "resume" : "pause";
    mutations.lifecycle.mutate(
      { sessionId: session.id, action },
      {
        onSuccess: () => notify.success(tDraft("lifecycleSuccess", { action: tDraft(`actions.${action}`) }))
      }
    );
  };

  const runConfirmed = () => {
    const action = confirmedAction;
    if (!action) return;
    if (refusal != null) {
      setConfirming(null);
      return;
    }
    if (action === "autopick") {
      if (!currentPick) return;
      mutations.autopick.mutate(
        { pickId: currentPick.id, teamId: currentPick.draft_team_id, version: currentPick.version },
        {
          onSuccess: () => {
            notify.success(t("actionSuccess.autopick"));
            setConfirming(null);
          }
        }
      );
      return;
    }
    // Only an export answers with advisories; the other verbs just confirm.
    const notifyResult = (advisories: string[]) => {
      const showResult = advisories.length ? notify.warning : notify.success;
      showResult(t(`actionSuccess.${action}`), {
        description: advisories.join("\n")
      });
      setConfirming(null);
    };
    if (action === "export") {
      exportMutation.mutate(undefined, {
        onSuccess: (result) => notifyResult(result.advisories)
      });
      return;
    }
    mutations.lifecycle.mutate(
      { sessionId: session.id, action, pick: confirming?.pick },
      { onSuccess: () => notifyResult([]) }
    );
  };

  return (
    <>
      <div className="flex flex-wrap gap-2">
        {session.status === "live" && (
          <Button variant="outline" disabled={mutations.lifecycle.isPending} onClick={toggleClock}>
            {tDraft("actions.pause")}
          </Button>
        )}
        {session.status === "paused" && (
          <Button
            disabled={resumeBlocked || mutations.lifecycle.isPending}
            aria-describedby={resumeBlocked ? resumeReasonId : undefined}
            onClick={toggleClock}
          >
            {tDraft("actions.resume")}
          </Button>
        )}
        {session.status === "live" && currentPick && (
          <Button variant="outline" onClick={() => setConfirming({ action: "autopick", pick: currentPick })}>
            {t("actions.autopick")}
          </Button>
        )}
        {lastPick && ["live", "paused", "completed"].includes(session.status) && (
          <Button variant="outline" onClick={() => setConfirming({ action: "rollback", pick: lastPick })}>
            {t("actions.rollback")}
          </Button>
        )}
        {["live", "paused", "ready"].includes(session.status) && (
          <Button variant="destructive" onClick={() => setConfirming({ action: "cancel", pick: null })}>
            {t("actions.cancel")}
          </Button>
        )}
        {session.status === "completed" && (
          <Button onClick={() => setConfirming({ action: "export", pick: null })}>{t("actions.export")}</Button>
        )}
        {session.status === "paused" && resumeBlocked && (
          <p id={resumeReasonId} className="basis-full text-caption text-muted-foreground">
            {t("resumeBlocked")}
          </p>
        )}
      </div>

      <ConfirmDialog
        open={confirmedAction != null}
        onOpenChange={(open) => !open && setConfirming(null)}
        intent={{
          title: confirmedAction ? t(`confirm.${confirmedAction}.title`) : "",
          description:
            refusal ?? (confirmedAction ? t(`confirm.${confirmedAction}.description`, { team: teamNameOf(board, confirming?.pick ?? null) }) : ""),
          confirmLabel: refusal != null ? tCommon("close") : confirmedAction ? t(`actions.${confirmedAction}`) : "",
          tone: confirmedAction === "cancel" ? "danger" : "warning"
        }}
        pending={pending}
        onConfirm={runConfirmed}
      />
    </>
  );
}
