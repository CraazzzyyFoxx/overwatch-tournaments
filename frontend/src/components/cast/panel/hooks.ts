"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNow, useTranslations } from "next-intl";

import { applyCastState } from "@/hooks/cast/useCastState";
import { ApiError } from "@/lib/api/error";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { formationModes } from "@/lib/tournament/flow-nodes";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { WordedError } from "@/lib/worded-error";
import castService from "@/services/cast.service";
import encounterService from "@/services/encounter.service";
import tournamentService from "@/services/tournament.service";
import type { CastControl, CastObs, CastUpdate } from "@/types/cast.types";

/** What the public state leaves out. No event carries it: the panel's poll does. */
export type CastCrew = Pick<CastControl, "invite_tag" | "aired" | "players" | "crew">;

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
      const { state, obs: _, ...crew } = control;
      // A read that started before a press must not bring back the tag that press replaced.
      if (applyCastState(queryClient, state).revision === state.revision) {
        queryClient.setQueryData<CastCrew>(castQueryKeys.crew(workspaceId), crew);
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
  return {
    obs: silent ? null : (query.data ?? null),
    isPending: query.isPending,
    isError: query.isError,
    refetch: query.refetch
  };
}

const NO_CREW: CastCrew = { invite_tag: null, aired: [], players: [], crew: [] };

/** Whom the teams invite, whom the caster invites, who may be casting, and which matches were on air already. Filled by `useCastObs`. */
export function useCastCrew(workspaceId: number): CastCrew {
  const { data } = useQuery<CastCrew>({
    queryKey: castQueryKeys.crew(workspaceId),
    queryFn: () => castService.getControl(workspaceId),
    enabled: false
  });
  // For a minute of a deploy the older service answers, and names no `crew`.
  return { ...NO_CREW, ...data };
}

/** Whether the tournament makes its teams by a draft. The same read `useCastData` keeps. */
export function useHasDraft(tournamentId: number | null): boolean {
  const { data } = useQuery({
    queryKey: tournamentQueryKeys.detail(tournamentId ?? 0),
    queryFn: () => tournamentService.getPublicOverview(tournamentId!),
    enabled: tournamentId !== null,
    select: (tournament) => formationModes(tournament).has("draft"),
    meta: { suppressErrorToast: true }
  });
  return data ?? false;
}

/** The match on air as `useCastData` has read it. Call it before that hook, whose way of reading must stay the last word. */
export function useAirEncounter(encounterId: number | null) {
  return useQuery({
    queryKey: encounterQueryKeys.detail(encounterId),
    queryFn: () => encounterService.getEncounter(encounterId!),
    enabled: false,
    meta: { suppressErrorToast: true }
  }).data;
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
    mutationKey: castQueryKeys.update(workspaceId),
    mutationFn: (update: CastUpdate) => castService.update(workspaceId, update),
    onSuccess: (state, update) => {
      const latest = applyCastState(queryClient, state).revision === state.revision;
      if ("invite_tag" in update) {
        const invite_tag = update.invite_tag ?? null;
        if (latest) {
          queryClient.setQueryData<CastCrew>(castQueryKeys.crew(workspaceId), (crew = NO_CREW) => ({ ...crew, invite_tag }));
        }
      } else if (update.encounter_id !== undefined || update.next_encounter_id !== undefined || update.caster_hosts) {
        // The match picked changes the crew: the caster's own tag, the players to invite, what has been on air.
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
      notify.apiError(refusal ? new WordedError(t(refusal)) : error, { title: t("failed") });
    },
    meta: { suppressErrorToast: true, errorTitle: t("failed") }
  });
}
