"use client";

import { useMemo } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";

import { usePermissions } from "@/hooks/usePermissions";
import { useBracketRoundLabel } from "@/hooks/useBracketRoundLabel";
import { useRealtimeTopic } from "@/hooks/useRealtimeTopic";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { readAfresh } from "@/lib/realtime/read-afresh";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import adminService from "@/services/admin.service";
import encounterService from "@/services/encounter.service";
import type { PregameRoomRow } from "@/types/admin.types";

import { groupMatches, plannedStart } from "./model";

/** The rooms have no topic of their own: this poll is the live update of all but the watched match. */
const ROOMS_POLL_MS = 10_000;
const ENCOUNTERS_POLL_MS = 30_000;
const NO_ROOMS: PregameRoomRow[] = [];

/** The chosen tournament's matches and what goes on in each of them; at once in `watchedId`, the match on air or the next. */
export function useCastMatches(workspaceId: number, tournamentId: number | null, watchedId: number | null) {
  const queryClient = useQueryClient();
  const roundLabel = useBracketRoundLabel({ spoken: true });
  // A community's own role may run the broadcast without seeing the rooms: the matches are public all the same.
  const seesRooms = usePermissions().canAccessPermission("match.read", workspaceId);
  const encounters = useQuery({
    queryKey: tournamentQueryKeys.encounters(tournamentId ?? 0, workspaceId),
    queryFn: () => encounterService.getAll(1, "", tournamentId, -1, undefined, undefined, workspaceId),
    enabled: tournamentId !== null,
    refetchInterval: ENCOUNTERS_POLL_MS,
    meta: { suppressErrorToast: true }
  });
  // A match without a room is not in this read: the encounters are the list, the rooms say what goes on.
  const rooms = useQuery({
    queryKey: adminQueryKeys.pregameRooms(tournamentId ?? 0),
    queryFn: () => adminService.getPregameRooms(tournamentId!),
    enabled: tournamentId !== null && seesRooms,
    refetchInterval: ROOMS_POLL_MS,
    meta: { suppressErrorToast: true }
  });

  const refreshRooms = () => void readAfresh(queryClient, adminQueryKeys.pregameRooms(tournamentId ?? 0));
  const roomTopic = (name: string) => (seesRooms && watchedId !== null ? `encounter:${watchedId}:${name}` : null);
  useRealtimeTopic(roomTopic("map-veto"), refreshRooms);
  useRealtimeTopic(roomTopic("pick-ban:hero"), refreshRooms);
  useRealtimeTopic<{ resources?: string[] }>(
    seesRooms && tournamentId !== null ? `tournament:${tournamentId}:invalidation` : null,
    (event) => {
      if (event.data.resources?.includes("tournament.encounters")) refreshRooms();
    }
  );

  const roomRows = seesRooms ? rooms.data?.rooms : NO_ROOMS;
  const groups = useMemo(
    () =>
      encounters.data && roomRows
        ? groupMatches(encounters.data.results, roomRows, roundLabel)
        : { open: [], finished: [] },
    [encounters.data, roomRows, roundLabel]
  );
  const startsAt = useMemo(() => plannedStart(encounters.data?.results ?? []), [encounters.data]);
  return {
    ...groups,
    startsAt,
    isReady: encounters.data !== undefined && roomRows !== undefined,
    isError: encounters.isLoadingError || (seesRooms && rooms.isLoadingError),
    error: [encounters.error, rooms.error],
    refetch: () => Promise.all([encounters.refetch(), seesRooms ? rooms.refetch() : null])
  };
}

export type CastMatches = ReturnType<typeof useCastMatches>;
