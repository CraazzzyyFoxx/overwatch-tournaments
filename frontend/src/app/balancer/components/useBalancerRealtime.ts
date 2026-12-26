"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useCallback, useEffect, useRef } from "react";

import { useInvalidation } from "@/hooks/useInvalidation";
import { useRealtimeTopic } from "@/hooks/useRealtimeTopic";
import { realtimeClient } from "@/services/realtime.service";
import balancerService from "@/services/balancer.service";
import { useRealtimeStore } from "@/stores/realtime.store";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import type { RealtimeEventEnvelope } from "@/types/realtime.types";

import type { JobAction } from "./useBalancerJob";
import { appendGeneratedVariants, type JobResultContext } from "./balancer-job-result";
import type { BalanceVariant } from "@/components/balancer/workspace-helpers";
import { balancerQueryKeys } from "@/lib/balancer/query-keys";

/**
 * Tournament-scoped balancer topic. Access is gated by workspace membership in
 * the gateway ACL (`tournament:*:balancer`, acl.go).
 */
export function balancerRealtimeTopic(tournamentId: number | null): string | null {
  return tournamentId != null ? `tournament:${tournamentId}:balancer` : null;
}

// Event-type literals mirror shared/services/balancer_realtime.py.
const PRESENCE_EVENT = "balancer.presence";
const JOB_EVENT_PREFIX = "balancer_job.";
const CONFIG_CHANGED_EVENT = "balancer.config_changed";

type BalancerJobEventData = {
  tournament_id?: number;
  /** The formation node the job balances; `null` for a job that names none. */
  formation_node_id?: number | null;
  job_id: string;
  status: string;
  progress?: { percent?: number | null; current?: number | null; total?: number | null } | null;
  error?: string | null;
};

type PresenceEventData = {
  user_ids?: number[];
};

type UseBalancerRealtimeOptions = {
  tournamentId: number | null;
  /** The formation node this page balances: jobs of another node on the same topic are not ours. */
  formationNodeId: number | null;
  dispatchJob: React.Dispatch<JobAction>;
  setVariants: React.Dispatch<React.SetStateAction<BalanceVariant[]>>;
  setActiveVariantId: React.Dispatch<React.SetStateAction<string | null>>;
  setPresence: (userIds: number[]) => void;
};

function extractPercent(progress: BalancerJobEventData["progress"]): number | null {
  if (!progress) {
    return null;
  }
  if (typeof progress.percent === "number") {
    return progress.percent;
  }
  const { current, total } = progress;
  if (typeof current === "number" && typeof total === "number" && total > 0) {
    return (current / total) * 100;
  }
  return null;
}

/** Whether a job event belongs to the node the page works on (an event naming no node is everyone's). */
export function isJobOfNode(data: BalancerJobEventData, formationNodeId: number | null): boolean {
  return data.formation_node_id == null || formationNodeId == null || data.formation_node_id === formationNodeId;
}

export function useBalancerRealtime({
  tournamentId,
  formationNodeId,
  dispatchJob,
  setVariants,
  setActiveVariantId,
  setPresence
}: UseBalancerRealtimeOptions): {
  registerLocalJob: (jobId: string, context: JobResultContext) => void;
} {
  const t = useTranslations("balancerTool.page.job");
  const topic = balancerRealtimeTopic(tournamentId);
  const connectionState = useRealtimeStore((state) => state.connectionState);
  const queryClient = useQueryClient();

  // Run-local context (skipped/config) keyed by job id, so the shared succeeded
  // handler can label variants exactly as the initiator's run intended.
  const jobContextRef = useRef<Map<string, JobResultContext>>(new Map());
  // Guard against applying the same job result twice (e.g. live event + replay).
  const appliedJobsRef = useRef<Set<string>>(new Set());

  // The balancer page's query freshness (registrations, saved balance) comes
  // from the tournament's invalidation topic, not from the balancer events
  // below: those carry job progress and presence, which no cache holds.
  useInvalidation({ scopeKind: "tournament", scopeId: tournamentId });

  const registerLocalJob = useCallback((jobId: string, context: JobResultContext) => {
    jobContextRef.current.set(jobId, context);
  }, []);

  // The node on screen NOW: a result fetched for one node must not land in another's state after a switch.
  const currentNodeRef = useRef(formationNodeId);
  useEffect(() => {
    currentNodeRef.current = formationNodeId;
  }, [formationNodeId]);

  const handleJobSucceeded = useCallback(
    async (jobId: string, originNodeId: number | null) => {
      if (appliedJobsRef.current.has(jobId)) {
        return;
      }
      appliedJobsRef.current.add(jobId);
      dispatchJob({ type: "update", status: "succeeded", message: t("completed"), progress: 100 });
      try {
        const result = await balancerService.getBalanceJobResult(jobId);
        if (originNodeId !== null && currentNodeRef.current !== originNodeId) {
          jobContextRef.current.delete(jobId);
          return;
        }
        const context = jobContextRef.current.get(jobId) ?? {};
        appendGeneratedVariants(setVariants, setActiveVariantId, result, context);
        jobContextRef.current.delete(jobId);
        dispatchJob({ type: "clear" });
        notify.success(t("completed"));
      } catch (error) {
        const message = error instanceof Error ? error.message : t("resultFetchFailed");
        dispatchJob({ type: "update", status: "failed", message, progress: null });
        notify.error(t("failed"), { description: message });
      }
    },
    [dispatchJob, setActiveVariantId, setVariants, t]
  );

  const handleJobEvent = useCallback(
    (eventType: string, data: BalancerJobEventData) => {
      if (!isJobOfNode(data, formationNodeId)) {
        return;
      }
      const percent = extractPercent(data.progress);
      switch (eventType) {
        case "balancer_job.queued":
          dispatchJob({ type: "update", status: "queued", message: t("queued"), progress: 0 });
          return;
        case "balancer_job.running":
        case "balancer_job.progress":
          dispatchJob({
            type: "update",
            status: "running",
            message: t("running"),
            progress: percent
          });
          return;
        case "balancer_job.succeeded":
          void handleJobSucceeded(data.job_id, data.formation_node_id ?? formationNodeId);
          return;
        case "balancer_job.failed": {
          const message = data.error ?? t("failed");
          dispatchJob({ type: "update", status: "failed", message, progress: null });
          notify.error(t("failed"), { description: message });
          return;
        }
        default:
          return;
      }
    },
    [dispatchJob, formationNodeId, handleJobSucceeded, t]
  );

  const handleEvent = useCallback(
    (event: RealtimeEventEnvelope) => {
      const { event_type: eventType, data } = event;
      if (eventType === PRESENCE_EVENT) {
        setPresence((data as PresenceEventData).user_ids ?? []);
        return;
      }
      if (eventType.startsWith(JOB_EVENT_PREFIX)) {
        handleJobEvent(eventType, data as BalancerJobEventData);
        return;
      }
      if (eventType === CONFIG_CHANGED_EVENT) {
        // Admin-only read with no server-side cache and no other consumer, so
        // it refreshes from its own domain event rather than through the
        // invalidation vocabulary — a shared resource name buys nothing when
        // there is nobody to keep in agreement. Everything a balancer write
        // stales for the PUBLIC side travels as tournament resources.
        void queryClient.invalidateQueries({
          queryKey: balancerQueryKeys.tournamentConfig(tournamentId),
        });
      }
    },
    [handleJobEvent, queryClient, setPresence, tournamentId]
  );

  useRealtimeTopic(topic, handleEvent);

  // Surface a rejected balancer subscription instead of letting the job
  // indicator hang. The events that drive progress + the result are delivered
  // only over this topic, so if the gateway ACL denies it (e.g. `forbidden`)
  // nothing will ever arrive — clear the optimistic state and tell the user
  // once, rather than spinning silently (the old behaviour only console.warn'd).
  const subscriptionError = useRealtimeStore((state) =>
    topic ? state.topicErrors[topic] : undefined
  );
  const notifiedErrorRef = useRef<string | null>(null);
  useEffect(() => {
    if (!subscriptionError || topic == null) {
      notifiedErrorRef.current = null;
      return;
    }
    const key = `${topic}:${subscriptionError.code}`;
    if (notifiedErrorRef.current === key) {
      return;
    }
    notifiedErrorRef.current = key;
    dispatchJob({ type: "clear" });
    notify.error(t("realtimeUnavailable"), {
      description:
        subscriptionError.code === "forbidden"
          ? t("realtimeForbidden")
          : subscriptionError.message
    });
  }, [subscriptionError, topic, dispatchJob, t]);

  // Reset presence and the applied-job guard when switching tournaments; the new
  // topic re-emits a fresh presence frame on subscribe.
  useEffect(() => {
    setPresence([]);
    appliedJobsRef.current.clear();
    jobContextRef.current.clear();
  }, [tournamentId, setPresence]);

  // Re-seed catch-up replay from the latest cursor for this topic when the
  // socket comes back: a replay gap would otherwise swallow job events, which
  // exist nowhere else. The queries are covered by the invalidation topic's own
  // catch-up.
  const previousConnectionRef = useRef(connectionState);
  useEffect(() => {
    const previous = previousConnectionRef.current;
    previousConnectionRef.current = connectionState;
    if (previous === "reconnecting" && connectionState === "connected" && topic) {
      realtimeClient.resubscribe(topic);
    }
  }, [connectionState, topic]);

  return { registerLocalJob };
}
