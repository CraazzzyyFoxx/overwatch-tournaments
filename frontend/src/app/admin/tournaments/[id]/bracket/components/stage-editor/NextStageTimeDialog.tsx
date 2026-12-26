"use client";

import { useId, useState } from "react";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { EntityFormDialog } from "@craazzzyyfoxx/admin-kit/kit/EntityFormDialog";
import { DateTimePicker } from "@/components/ui/date-picker";
import { useFlowErrorMessage } from "@/hooks/useFlowErrorNotifier";
import { useWorkspaceTimezone } from "@/hooks/useWorkspaceTimezone";
import { getApiErrorMessage } from "@/lib/api/error";
import { notify } from "@/lib/notify";
import { flowErrorCode } from "@/lib/tournament/flow-errors";
import { nodesOfKind } from "@/lib/tournament/flow-nodes";
import { getUtcOffsetLabel, zonedInputToUtc } from "@/lib/workspace/timezone";
import adminService from "@/services/admin.service";
import type { TournamentFlowNode } from "@/types/flow.types";
import type { Stage, Tournament } from "@/types/tournament.types";

const isWaiting = (node: TournamentFlowNode) => node.status === "draft" || node.status === "ready";
const hasStart = (node: TournamentFlowNode) => node.schedule.some((row) => row.phase === "start");

/** The node of the phase after `stage` that waits to start and has no start time; null when that phase is timed or absent. */
function nextUntimedStage(stage: Stage, stages: readonly Stage[], tournament: Tournament): TournamentFlowNode | null {
  const nodes = nodesOfKind(tournament, "stage");
  const waiting = stages
    .filter((candidate) => candidate.order > stage.order)
    .sort((left, right) => left.order - right.order || left.id - right.id)
    .flatMap(({ id, order }) => {
      const node = nodes.find((entry) => entry.stage_id === id);
      return node && isWaiting(node) ? [{ node, order }] : [];
    });
  // Parallel stages share an order: any of them may be the one without a time.
  const untimed = waiting.find(({ node, order }) => order === waiting[0].order && !hasStart(node));
  return untimed?.node ?? null;
}

/**
 * Asked once after an organizer starts `stage`: when the next one begins. Mount it when the start succeeds. The stage
 * it asks about is picked then and kept, so a refetch behind the open dialog cannot swap it, only close it.
 */
export function NextStageTimeDialog({
  stage,
  stages,
  tournament,
  onChanged
}: Readonly<{ stage: Stage; stages: readonly Stage[]; tournament: Tournament; onChanged: () => void }>) {
  const t = useTranslations("adminBracket.nextStageTime");
  const tSchedule = useTranslations("adminTournament.schedule");
  const timezone = useWorkspaceTimezone();
  const flowMessage = useFlowErrorMessage();
  const fieldId = useId();
  // The stage's own row is still the one from before the move: a finished stage was reopened, not started.
  const [next] = useState(() =>
    stage.status === "completed" ? null : nextUntimedStage(stage, stages, tournament)
  );
  const [open, setOpen] = useState(true);
  const [startsAt, setStartsAt] = useState("");

  // Once the stage got a time or moved on elsewhere, there is nothing to ask.
  const current = nodesOfKind(tournament, "stage").find((node) => node.id === next?.id);
  if (open && !(current && isWaiting(current) && !hasStart(current))) setOpen(false);

  const saveMutation = useMutation({
    mutationFn: (nodeId: number) =>
      adminService.setNodeSchedule(
        nodeId,
        [{ phase: "start", starts_at: zonedInputToUtc(startsAt, timezone) ?? startsAt, ends_at: null }],
        { onlyIfUnscheduled: true }
      ),
    onSuccess: () => {
      setOpen(false);
      onChanged();
    },
    onError: (error) => {
      // Another organizer was first: their schedule stands, and this page has yet to read it.
      if (flowErrorCode(error) !== "node_already_scheduled") return;
      setOpen(false);
      notify.error(flowMessage(error) ?? getApiErrorMessage(error));
      onChanged();
    },
    meta: { suppressErrorToast: true }
  });

  if (next === null) return null;

  return (
    <EntityFormDialog
      open={open}
      onOpenChange={setOpen}
      title={t("title", { stage: next.name })}
      description={t(tournament.auto_transitions_enabled ? "automatic" : "manual")}
      cancelLabel={t("skip")}
      submitDisabled={!startsAt}
      isSubmitting={saveMutation.isPending}
      errorMessage={
        saveMutation.isError
          ? (flowMessage(saveMutation.error) ?? getApiErrorMessage(saveMutation.error))
          : undefined
      }
      contentClassName="max-w-lg"
      onSubmit={() => saveMutation.mutate(next.id)}
    >
      <DateTimePicker
        id={fieldId}
        timeId={`${fieldId}-time`}
        disabled={saveMutation.isPending}
        value={startsAt}
        onChange={setStartsAt}
      />
      <p className="text-xs text-muted-foreground">
        {tSchedule("timezoneLabel", {
          label: tSchedule("timezone"),
          timezone,
          offset: getUtcOffsetLabel(timezone)
        })}
      </p>
    </EntityFormDialog>
  );
}
