"use client";

import { useMemo, useState } from "react";
import { useQueries, useQuery, useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { heroCardQuery, inTime, MINUTE, ON_AIR, settled } from "@/hooks/cast/reads";
import { useRealtimeTopic } from "@/hooks/useRealtimeTopic";
import { useRoleName } from "@/hooks/useRoleName";
import { currentDraftBoard, draftCardUserIds, toCastDraft, type CastDraft } from "@/lib/cast/draft";
import { applyDraftEvent, draftEventNeedsSnapshot } from "@/lib/draft/logic";
import { readAfresh } from "@/lib/realtime/read-afresh";
import { disciplineQueryKeys } from "@/lib/site/discipline-query-keys";
import { nodesOfKind } from "@/lib/tournament/flow-nodes";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import disciplineService from "@/services/discipline.service";
import draftService from "@/services/draft.service";
import tournamentService from "@/services/tournament.service";
import type { DraftEventData } from "@/types/draft.types";
import type { RealtimeEventEnvelope } from "@/types/realtime.types";
import type { UserDraftCard } from "@/types/user.types";

type DraftEvent = RealtimeEventEnvelope<DraftEventData>;

/** Module-level: `useQueries` re-runs an inline `combine` on every render. */
const combineCards = (results: UseQueryResult<{ userId: number; card: UserDraftCard }>[]) =>
  Object.fromEntries(results.flatMap(({ data }) => (data ? [[data.userId, data.card] as const] : [])));

/** The draft of a tournament, live. `draft` is `null` for a tournament without one. */
export function useCastDraft({
  enabled,
  workspaceId,
  tournamentId,
  clockOffset
}: {
  /** A scene on this page shows the draft. */
  enabled: boolean;
  workspaceId: number;
  tournamentId: number | null;
  /** This computer's clock minus the server's. */
  clockOffset: number;
}): { draft: CastDraft | null; settled: boolean } {
  const t = useTranslations("cast.render");
  const nameOfRole = useRoleName();
  const queryClient = useQueryClient();
  const wanted = enabled && tournamentId !== null;

  // `useCastData`'s own read of the tournament, which also keeps it fresh.
  const tournament = useQuery({
    ...ON_AIR,
    queryKey: tournamentQueryKeys.detail(tournamentId ?? 0),
    queryFn: inTime(() => tournamentService.getPublicOverview(tournamentId!)),
    enabled: wanted
  });
  // A tournament that never drafts has no such node, and nothing is asked. The server answers for a node with its
  // running session, else the last.
  const nodes = wanted
    ? nodesOfKind(tournament.data, "formation").filter((node) => node.config.mode === "draft")
    : [];
  const boardKey = (nodeId: number) => tournamentQueryKeys.draftBoard(tournamentId ?? 0, nodeId);
  const reads = useQueries({
    queries: nodes.map((node) => ({
      ...ON_AIR,
      queryKey: boardKey(node.id),
      queryFn: inTime(() => draftService.getTournamentBoard(tournamentId!, node.id)),
      // No event tells of a new session. Once the teams are formed there will be none.
      refetchInterval: node.status === "completed" ? (false as const) : MINUTE
    }))
  });
  const snapshot = currentDraftBoard(reads.flatMap(({ data }) => data ?? []));
  const shownNode = nodes[reads.findIndex(({ data }) => data != null && data === snapshot)];

  // Kept beside the snapshot, not written into it: a read that left before an event would come back without it.
  const topic = snapshot && `draft:${snapshot.session.id}:board`;
  const [heard, setHeard] = useState<{ topic: string | null; events: DraftEvent[] }>({ topic: null, events: [] });
  const reread = () => {
    if (shownNode) void readAfresh(queryClient, boardKey(shownNode.id));
  };
  useRealtimeTopic<DraftEventData>(
    topic,
    (event) => {
      if (event.event_type === "draft.presence") return;
      const known = snapshot?.last_event_id ?? 0;
      setHeard((last) => ({
        topic,
        events: [...(last.topic === topic ? last.events.filter(({ event_id }) => event_id > known) : []), event]
      }));
      if (draftEventNeedsSnapshot(event)) reread();
    },
    [],
    reread
  );
  const board = useMemo(() => {
    if (!snapshot || heard.topic !== topic) return snapshot;
    return heard.events
      .filter((event) => event.event_id > (snapshot.last_event_id ?? 0))
      .sort((left, right) => left.event_id - right.event_id)
      .reduce(applyDraftEvent, snapshot);
  }, [snapshot, heard, topic]);

  const discipline = board?.session.discipline ?? "";
  const metadata = useQuery({
    ...ON_AIR,
    queryKey: disciplineQueryKeys.metadata(workspaceId, discipline),
    queryFn: inTime(() => disciplineService.metadata(workspaceId, discipline)),
    enabled: discipline !== "",
    staleTime: 5 * MINUTE
  }).data;
  const cards = useQueries({
    queries: board ? draftCardUserIds(board).map((userId) => heroCardQuery(workspaceId, discipline, userId)) : [],
    combine: combineCards
  });

  const draft = useMemo(
    () => board && toCastDraft({ board, cards, metadata: metadata ?? null, nameOfRole, clockOffset, t }),
    [board, cards, metadata, nameOfRole, clockOffset, t]
  );
  return { draft, settled: !wanted || (settled(tournament) && reads.every(settled)) };
}
