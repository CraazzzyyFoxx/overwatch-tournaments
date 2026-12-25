"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNow, useTranslations } from "next-intl";

import { applyCastState } from "@/hooks/cast/useCastState";
import { ApiError } from "@/lib/api/error";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { notify } from "@/lib/notify";
import castService from "@/services/cast.service";
import type { CastObs, CastUpdate } from "@/types/cast.types";

const OBS_POLL_MS = 15_000;
/** A report lives a minute on the server; a panel that cannot reach it stops trusting its last one as fast. */
const OBS_SILENCE_MS = 60_000;

/**
 * What the caster's OBS last said, under the key `cast.obs` events write to.
 * Its age is counted from when it reached this device: `seen_at` is the
 * server's clock, and the server already answers `null` for an old report.
 */
export function useCastObs(workspaceId: number) {
  const queryClient = useQueryClient();
  const queryKey = castQueryKeys.obs(workspaceId);
  const now = useNow({ updateInterval: OBS_POLL_MS });
  const query = useQuery({
    queryKey,
    queryFn: async () => {
      const updates = queryClient.getQueryState(queryKey)?.dataUpdateCount;
      const control = await castService.getControl(workspaceId);
      // A read that started before a press must not bring back the tag that press replaced.
      if (applyCastState(queryClient, control.state).revision === control.state.revision) {
        queryClient.setQueryData(castQueryKeys.inviteTag(workspaceId), control.invite_tag);
      }
      // An event that came while this read was on its way knows better than an answer given before it.
      const known = queryClient.getQueryData<CastObs | null>(queryKey) ?? null;
      const overtaken =
        control.obs === null
          ? queryClient.getQueryState(queryKey)?.dataUpdateCount !== updates
          : known !== null && Date.parse(known.seen_at) > Date.parse(control.obs.seen_at);
      return overtaken ? known : control.obs;
    },
    refetchInterval: OBS_POLL_MS,
    // The panel lies behind other tabs and docks for most of a broadcast.
    refetchIntervalInBackground: true,
    meta: { suppressErrorToast: true }
  });
  const silent = now.getTime() - query.dataUpdatedAt > OBS_SILENCE_MS;
  return { obs: silent ? null : (query.data ?? null), isError: query.isError, refetch: query.refetch };
}

/** Whom the teams invite to their lobby. Not public, so no event carries it: the panel's poll brings it. */
export function useInviteTag(workspaceId: number): string | null {
  const { data } = useQuery({
    queryKey: castQueryKeys.inviteTag(workspaceId),
    queryFn: async () => (await castService.getControl(workspaceId)).invite_tag,
    enabled: false
  });
  return data ?? null;
}

const REFUSALS = [
  "cast_no_tournament",
  "cast_match_not_ready",
  "cast_match_changed",
  "cast_tournament_hidden"
] as const;

/** One press of a panel button. Every button owns its own, so only the pressed one shows as pending. */
export function useCastUpdate(workspaceId: number) {
  const queryClient = useQueryClient();
  const t = useTranslations("cast.panel.errors");
  return useMutation({
    mutationFn: (update: CastUpdate) => castService.update(workspaceId, update),
    onSuccess: (state, update) => {
      const latest = applyCastState(queryClient, state).revision === state.revision;
      if ("invite_tag" in update) {
        if (latest) queryClient.setQueryData(castQueryKeys.inviteTag(workspaceId), update.invite_tag);
      } else if (update.encounter_id || update.next_encounter_id) {
        // The first match picked fills in the caster's own tag, which the public answer leaves out.
        void queryClient.invalidateQueries({ queryKey: castQueryKeys.obs(workspaceId) });
      }
    },
    onError: (error) => {
      const refusal =
        error instanceof ApiError
          ? REFUSALS.find((code) => error.details.some((detail) => detail.code === code))
          : undefined;
      if (refusal === "cast_match_changed") {
        void queryClient.invalidateQueries({ queryKey: castQueryKeys.state(workspaceId) });
      }
      if (refusal) notify.error(t(refusal));
      else notify.apiError(error, { title: t("failed") });
    },
    meta: { suppressErrorToast: true }
  });
}
