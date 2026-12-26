import { useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import type { ConfirmIntent } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { useFlowPath } from "@/hooks/useFlowPath";
import { ApiError } from "@/lib/api/error";
import { FFA_STAGE_TYPES } from "@/lib/bracket/projection";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import adminService from "@/services/admin.service";
import type { Stage, StageItem, StageNodeStatus } from "@/types/tournament.types";
import type { Team } from "@/types/team.types";

/** Every confirm-guarded stage operation, and what the dialog says about it. */
type PendingOp =
  | { kind: "delete-stage" }
  | { kind: "clear-matches" }
  | { kind: "delete-item"; item: StageItem }
  | { kind: "remove-input"; inputId: number; label: string }
  | { kind: "seed"; mode?: "captain_rank" }
  | { kind: "merge" }
  | { kind: "revert" }
  | { kind: "regenerate" };

interface StageOperationsOptions {
  stage: Stage;
  teams: Team[];
  hasEncounters: boolean;
  mergeCandidates: Stage[];
  mergedName: string;
  onChanged: () => void;
  /** After a delete or a merge the selected stage is gone. */
  onSelect: (stageId: number | null) => void;
}

/**
 * The stage's one-shot operations and the confirmation pending on one of them:
 * everything `StageEditor`'s single `ConfirmDialog` swaps its `intent` between.
 */
export function useStageOperations({
  stage,
  teams,
  hasEncounters,
  mergeCandidates,
  mergedName,
  onChanged,
  onSelect
}: StageOperationsOptions) {
  const t = useTranslations("adminBracket.editor");
  const tRoot = useTranslations("adminBracket");
  const intentT = t as unknown as (key: string, values?: Record<string, unknown>) => string;
  const intentRootT = tRoot as unknown as (key: string, values?: Record<string, unknown>) => string;
  const [pendingOp, setPendingOp] = useState<PendingOp | null>(null);
  const flowPath = useFlowPath(stage.tournament_id);
  const transitionTitle = (target: StageNodeStatus) => (target === "draft" ? t("revertError") : t("transitionError"));

  // Every lifecycle move is one `NODE_TRANSITIONS.stage` step of the stage's node; the server runs its side effects.
  const transitionMutation = useMutation({
    // `onError` toasts it with the steps to take first; the title takes that toast away once the move works.
    meta: { suppressErrorToast: true, errorTitle: transitionTitle, errorRow: () => stage.id },
    mutationFn: (target: StageNodeStatus) => adminService.transitionNode(stage.node_id, target),
    onSuccess: (_node, target) => {
      setPendingOp(null);
      onChanged();
      if (target === "draft") notify.success(t("reverted"));
    },
    onError: (error, target) => {
      setPendingOp(null);
      // A refused start names one blocked step; the plan lists every move it waits on, in order.
      const steps =
        error instanceof ApiError && error.status === 409 ? flowPath.prerequisites(stage.node_id, target) : null;
      notify.apiError(error, { title: transitionTitle(target), row: stage.id, description: steps ?? undefined });
    }
  });

  const generateMutation = useMutation({
    meta: { errorTitle: t("generateError"), errorRow: () => stage.id },
    mutationFn: (operation: "generate" | "regenerate") =>
      operation === "regenerate" ? adminService.regenerateStage(stage.id) : adminService.generateBracket(stage.id),
    onSuccess: () => {
      setPendingOp(null);
      onChanged();
    }
  });

  const clearMatchesMutation = useMutation({
    meta: { errorTitle: t("clearMatchesError"), errorRow: () => stage.id },
    mutationFn: () => adminService.clearStageEncounters(stage.id),
    onSuccess: () => {
      setPendingOp(null);
      onChanged();
    }
  });

  const applyBestOfMutation = useMutation({
    meta: { errorTitle: t("applyBestOfError"), errorRow: () => stage.id },
    mutationFn: () => adminService.applyStageBestOf(stage.id),
    onSuccess: ({ updated }) => {
      notify.success(t("updatedBestOf", { count: updated }));
      onChanged();
    }
  });

  const deleteMutation = useMutation({
    meta: { errorTitle: t("deleteStageError"), errorRow: () => stage.id },
    mutationFn: () => adminService.deleteStage(stage.id),
    onSuccess: () => {
      setPendingOp(null);
      onSelect(null);
      onChanged();
    }
  });

  const mergeMutation = useMutation({
    meta: { errorTitle: t("mergeError") },
    mutationFn: () =>
      adminService.mergeGroupStages(stage.id, {
        source_stage_ids: mergeCandidates.map((candidate) => candidate.id),
        target_name: mergedName
      }),
    onSuccess: (merged) => {
      setPendingOp(null);
      onSelect(merged.id);
      onChanged();
    }
  });

  const seedMutation = useMutation({
    meta: { errorTitle: t("seedError"), errorRow: () => stage.id },
    mutationFn: (mode: "snake_sr" | "captain_rank") =>
      adminService.seedTeams(stage.id, {
        team_ids: teams.map((team) => team.id),
        mode
      }),
    onSuccess: () => {
      setPendingOp(null);
      onChanged();
    }
  });

  const deleteItemMutation = useMutation({
    meta: { errorTitle: t("deleteItemError"), errorRow: (stageItemId: number) => stageItemId },
    mutationFn: (stageItemId: number) => adminService.deleteStageItem(stageItemId),
    onSuccess: () => {
      setPendingOp(null);
      onChanged();
    }
  });

  const removeInputMutation = useMutation({
    meta: { errorTitle: t("removeSlotError"), errorRow: (inputId: number) => inputId },
    mutationFn: (inputId: number) => adminService.deleteStageItemInput(inputId),
    onSuccess: () => {
      setPendingOp(null);
      onChanged();
    }
  });

  const intent = pendingOp
    ? INTENTS(intentT, intentRootT)[pendingOp.kind](stage, pendingOp, {
        teamCount: teams.length,
        hasEncounters,
        mergedName,
        mergeCandidates
      })
    : NEUTRAL_INTENT;

  const pendingByOp: Record<PendingOp["kind"], boolean> = {
    "delete-stage": deleteMutation.isPending,
    "clear-matches": clearMatchesMutation.isPending,
    "delete-item": deleteItemMutation.isPending,
    "remove-input": removeInputMutation.isPending,
    seed: seedMutation.isPending,
    merge: mergeMutation.isPending,
    revert: transitionMutation.isPending,
    regenerate: generateMutation.isPending
  };
  const opPending = pendingOp ? pendingByOp[pendingOp.kind] : false;

  const runPendingOp = () => {
    if (!pendingOp) return;
    if (pendingOp.kind === "delete-stage") deleteMutation.mutate();
    else if (pendingOp.kind === "clear-matches") clearMatchesMutation.mutate();
    else if (pendingOp.kind === "delete-item") deleteItemMutation.mutate(pendingOp.item.id);
    else if (pendingOp.kind === "remove-input") removeInputMutation.mutate(pendingOp.inputId);
    else if (pendingOp.kind === "seed") seedMutation.mutate(pendingOp.mode ?? "snake_sr");
    else if (pendingOp.kind === "merge") mergeMutation.mutate();
    else if (pendingOp.kind === "revert") transitionMutation.mutate("draft");
    else generateMutation.mutate(pendingOp.kind);
  };

  return {
    pendingOp,
    setPendingOp,
    intent,
    opPending,
    runPendingOp,
    transitionMutation,
    generateMutation,
    applyBestOfMutation
  };
}

const NEUTRAL_INTENT: ConfirmIntent = {
  title: "",
  description: "",
  confirmLabel: "",
  tone: "neutral"
};

/**
 * The confirmations of the old screen, as intents of one dialog. The
 * copy is carried over verbatim: it is the only place that explains what each
 * operation does to already-generated matches.
 */
const INTENTS = (t: (key: string, values?: Record<string, unknown>) => string, tRoot: (key: string, values?: Record<string, unknown>) => string): Record<
  PendingOp["kind"],
  (
    stage: Stage,
    op: PendingOp,
    context: { teamCount: number; hasEncounters: boolean; mergedName: string; mergeCandidates: Stage[] }
  ) => ConfirmIntent
> => ({
  "delete-stage": (stage, _op, { hasEncounters }) => {
    // Lobbies pick no maps.
    const hasRules = !FFA_STAGE_TYPES.includes(stage.stage_type);
    return {
      title: t("deleteStageTitle"),
      description:
        t("deleteStageDescription", { name: stage.name }) +
        (hasRules && hasEncounters ? ` ${t("deleteStageKeepMaps")}` : ""),
      confirmLabel: t("deleteStageConfirm"),
      tone: "danger",
      cascade: [
        tRoot("extra.cascadeStageItems"),
        tRoot("extra.cascadeTeamSlots"),
        tRoot("extra.cascadeMatches"),
        ...(hasRules ? [tRoot("extra.cascadePickBan")] : [])
      ]
    };
  },
  "clear-matches": (stage) => ({
    title: t("clearMatches"),
    description:
      // A lobby's start time lives on its match alone; a round's is part of the stage.
      t(FFA_STAGE_TYPES.includes(stage.stage_type) ? "clearLobbiesDescription" : "clearMatchesDescription", {
        name: stage.name
      }) + (stage.is_published ? ` ${t("clearMatchesPublishedWarning")}` : ""),
    confirmLabel: t("clearMatches"),
    tone: "danger"
  }),
  "delete-item": (_stage, op) => {
    const item = op.kind === "delete-item" ? op.item : null;
    return {
      title: t("deleteItemTitle"),
      description: t("deleteItemDescription", { name: item?.name ?? "" }),
      confirmLabel: t("deleteItemConfirm"),
      tone: "danger",
      cascade: [
        tRoot("extra.cascadeTeamSlots"),
        tRoot("extra.cascadeItemMatches"),
        tRoot("extra.cascadeItemStandings")
      ]
    };
  },
  "remove-input": (_stage, op) => ({
    title: t("removeSlotTitle"),
    description: t("removeSlotDescription", { label: op.kind === "remove-input" ? op.label : t("slot") }),
    confirmLabel: t("removeSlotConfirm"),
    tone: "danger",
    cascade: [tRoot("extra.cascadeSeedSlot"), tRoot("extra.cascadeBracketPlace")]
  }),
  seed: (stage, op, { teamCount }) =>
    op.kind === "seed" && op.mode === "captain_rank"
      ? {
          title: t("reseedCaptainTitle"),
          description: t("reseedCaptainDescription", { teams: teamCount, name: stage.name }),
          confirmLabel: t("reseedConfirm"),
          tone: "warning",
          cascade: [tRoot("extra.cascadeManualAssignments")]
        }
      : {
          title: t("reseedTitle"),
          description: t("reseedDescription", { teams: teamCount, groups: stage.items.length, name: stage.name }),
          confirmLabel: t("reseedConfirm"),
          tone: "warning",
          cascade: [tRoot("extra.cascadeManualAssignments")]
        },
  merge: (_stage, _op, { mergedName, mergeCandidates }) => ({
    title: t("mergeTitle"),
    description: t("mergeDescription", { count: mergeCandidates.length, name: mergedName }),
    confirmLabel: t("mergeConfirm"),
    tone: "warning",
    cascade: mergeCandidates.map((candidate) => tRoot("extra.cascadeStage", { name: candidate.name }))
  }),
  revert: (stage) => ({
    title: t("revertTitle"),
    description: t("revertDescription", { name: stage.name }),
    confirmLabel: t("revertConfirm"),
    tone: "warning"
  }),
  regenerate: (stage) => ({
    title: t("regenerateTitle"),
    description: t("regenerateDescription", { name: stage.name }) +
      (stage.is_published ? ` ${t("regeneratePublishedWarning")}` : ""),
    confirmLabel: t("regenerateConfirm"),
    tone: "warning"
  })
});
