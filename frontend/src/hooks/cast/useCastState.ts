"use client";

import { useRef } from "react";
import { useQuery, useQueryClient, type QueryClient } from "@tanstack/react-query";

import { useRealtimeTopic } from "@/hooks/useRealtimeTopic";
import { isNotFoundError } from "@/lib/api/error";
import { castQueryKeys } from "@/lib/cast/query-keys";
import { readAfresh } from "@/lib/realtime/read-afresh";
import castService from "@/services/cast.service";
import type { CastCaster, CastMark, CastObs, CastState } from "@/types/cast.types";

const isId = (id: number | null | undefined): id is number => typeof id === "number" && id > 0;

/** One array for all: `useCastData` draws a new picture for every new one. */
const NO_MARKS: CastMark[] = [];
const NO_CASTERS: CastCaster[] = [];
/** For a minute of a deploy the pages are new and the service that answers them is not: it names neither. */
const UNSAID = { theme: null, casters: NO_CASTERS } satisfies Partial<CastState>;

/** An older command is history: the caster may have switched by hand since, and the replay buffer has moved on. */
const COMMAND_FRESH_MS = 10_000;

export interface ReceivedCastState extends CastState {
  /** This computer's clock when the state arrived: the moment `server_time` was true. */
  receivedAt: number;
}

/**
 * Folds an answer, from a read or an event, into the cache. The highest
 * `revision` wins, then the latest `server_time`: a read that started before a
 * change can land after the event that announced it, and must not put the
 * previous match back on air or pair an old `server_time` with a later moment.
 * The same answer twice (a press answers with what its event carries) keeps the first.
 */
export function applyCastState(queryClient: QueryClient, state: CastState): ReceivedCastState {
  const key = castQueryKeys.state(state.workspace_id);
  const known = queryClient.getQueryData<ReceivedCastState>(key);
  if (
    known &&
    (known.revision > state.revision ||
      (known.revision === state.revision && Date.parse(known.server_time) >= Date.parse(state.server_time)))
  ) {
    return known;
  }
  const received = { ...UNSAID, ...state, receivedAt: Date.now() };
  queryClient.setQueryData(key, received);
  return received;
}

/** The broadcast as a picture of one tournament sees it: while another one is on air, nothing is. */
export function pinCastState(state: ReceivedCastState, tournamentId: number): ReceivedCastState {
  if (state.tournament_id === tournamentId) return state;
  return {
    ...state,
    tournament_id: tournamentId,
    encounter_id: null,
    next_encounter_id: null,
    pause_until: null,
    swapped: false,
    marks: NO_MARKS,
    casters: NO_CASTERS,
    lobby: null,
    next_lobby: null,
    wait_until: null
  };
}

function isFreshCommand({ scene_at, server_time, receivedAt }: ReceivedCastState): boolean {
  if (scene_at === null) return false;
  const age = Date.parse(server_time) - Date.parse(scene_at) + (Date.now() - receivedAt);
  return age <= COMMAND_FRESH_MS;
}

/**
 * Whether the replay asked for between two states was asked for just now. The state does not say when, only that it
 * was after `before`. But every change is one revision: an event with the very next one is the request itself.
 */
function isFreshReplay(before: ReceivedCastState, after: ReceivedCastState, live: boolean): boolean {
  return (
    (live && after.revision === before.revision + 1) ||
    Date.parse(after.server_time) - Date.parse(before.server_time) <= COMMAND_FRESH_MS
  );
}

/**
 * What a community has on air, live: one read, then `workspace:{id}:cast`.
 * The caster's panel and every scene page read this one key.
 *
 * `onCommand` runs once for every scene the panel asked for in the last ten
 * seconds, whether an event or a read brought it. What a page missed for longer
 * is never replayed, and what its first read finds is the past: a source that
 * was just reloaded must not take the caster back to a scene he already left.
 * `onReplay` does the same for every request to save the replay buffer.
 */
export function useCastState(
  workspaceId: number | null | undefined,
  { onCommand, onReplay }: { onCommand?: (state: CastState) => void; onReplay?: () => void } = {}
) {
  const queryClient = useQueryClient();
  const enabled = isId(workspaceId);
  const key = castQueryKeys.state(workspaceId ?? null);
  /** The last command seen, run or too old to run; `null` before the first state. */
  const command = useRef<number | null>(null);

  // Run here and not from an effect: a hidden OBS source renders late, and it is the one that has to switch.
  const accept = (state: CastState, live: boolean) => {
    const before = queryClient.getQueryData<ReceivedCastState>(key);
    const accepted = applyCastState(queryClient, state);
    if (before && accepted.replay_command > before.replay_command && isFreshReplay(before, accepted, live)) onReplay?.();
    const seen = command.current;
    if (accepted.scene_command > (seen ?? -1)) {
      command.current = accepted.scene_command;
      if ((live || seen !== null) && isFreshCommand(accepted)) onCommand?.(accepted);
    }
    return accepted;
  };

  useRealtimeTopic<CastState | CastObs>(
    enabled ? `workspace:${workspaceId}:cast` : null,
    (event) => {
      if (event.event_type === "cast.obs") {
        queryClient.setQueryData(castQueryKeys.obs(workspaceId ?? null), event.data);
        return;
      }
      accept(event.data as CastState, true);
    },
    [],
    // The topic keeps no history: whatever happened before this moment is only in a read that starts after it.
    () => void readAfresh(queryClient, key)
  );

  return useQuery({
    queryKey: key,
    queryFn: async ({ signal }) => {
      const state = await castService.getState(workspaceId!);
      // Cancelled for a read that starts later (`readAfresh`): what this one saw may be the past.
      signal.throwIfAborted();
      return accept(state, false);
    },
    enabled,
    // The socket carries the changes; this is the floor under a socket that looks alive and is not.
    refetchInterval: 60_000,
    // A broadcast page has nobody to press "retry". A community that is not there is asked for once a minute.
    retry: (_, error) => !isNotFoundError(error),
    retryDelay: (attempt) => Math.min(1000 * 2 ** attempt, 15_000),
    meta: { suppressErrorToast: true }
  });
}
