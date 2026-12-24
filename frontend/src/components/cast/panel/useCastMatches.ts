"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { usePermissions } from "@/hooks/usePermissions";
import { useBracketRoundLabel } from "@/hooks/useBracketRoundLabel";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import adminService from "@/services/admin.service";
import encounterService from "@/services/encounter.service";
import type { PregameRoomRow } from "@/types/admin.types";

import { groupMatches } from "./model";

/** The rooms have no topic of their own, so this poll is the live update, as on the organizer's board. */
const ROOMS_POLL_MS = 10_000;
const ENCOUNTERS_POLL_MS = 30_000;
const NO_ROOMS: PregameRoomRow[] = [];

/** The chosen tournament's matches and what goes on in each of them. */
export function useCastMatches(workspaceId: number, tournamentId: number | null) {
  const roundLabel = useBracketRoundLabel();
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

  const roomRows = seesRooms ? rooms.data?.rooms : NO_ROOMS;
  const groups = useMemo(
    () =>
      encounters.data && roomRows
        ? groupMatches(encounters.data.results, roomRows, roundLabel)
        : { open: [], finished: [] },
    [encounters.data, roomRows, roundLabel]
  );
  return {
    ...groups,
    isReady: encounters.data !== undefined && roomRows !== undefined,
    isError: encounters.isLoadingError || (seesRooms && rooms.isLoadingError),
    refetch: () => Promise.all([encounters.refetch(), seesRooms ? rooms.refetch() : null])
  };
}

export type CastMatches = ReturnType<typeof useCastMatches>;
