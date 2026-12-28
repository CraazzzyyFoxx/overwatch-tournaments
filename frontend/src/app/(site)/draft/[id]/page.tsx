"use client";

import { useEffect } from "react";
import { useQuery } from "@tanstack/react-query";
import { ShieldAlert } from "lucide-react";
import { redirect, useParams, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";

import { DraftBoard, DraftStateFrame } from "@/components/draft/DraftBoard";
import { ObjectBackdrop } from "@/components/site/ObjectBackdrop";
import { tournamentHref } from "@/lib/tournament/url";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import draftService from "@/services/draft.service";
import { useWorkspaceStore } from "@/stores/workspace.store";
import { useDraftBoardQuery } from "@/hooks/useDraftData";
import { FLOW_NODE_PARAM, useFlowNodeParam } from "@/hooks/useFlowNodeParam";
import { draftFormationNode } from "@/lib/tournament/flow-nodes";
import { usePermissions } from "@/hooks/usePermissions";
import { useTournamentQuery } from "@/hooks/useTournamentClientData";
import { useTournamentPicture } from "@/hooks/useTournamentPicture";
import { useEntityWorkspace } from "@/hooks/useEntityWorkspace";
import { useErrorShown } from "@craazzzyyfoxx/admin-kit/kit/request-failures";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";

import { DraftRoomSkeleton } from "@/components/draft/DraftRoomSkeleton";
import { shouldShowInitialDraftSkeleton } from "@/components/draft/draft-loading-state";

/** How often a page with no draft to follow asks the tournament again: the organizer may be seeding one. */
const LOOKUP_POLL_MS = 60_000;

export default function PublicDraftRoomPage() {
  const t = useTranslations("draftRedesign");
  const params = useParams<{ id: string }>();
  const searchParams = useSearchParams();
  // Legacy numeric ref: this route is addressed by tournament id directly
  // (not by slug), and the backend resolves a numeric ref like any other.
  const tournamentQuery = useTournamentQuery(params.id);
  const tournament = tournamentQuery.data;
  // The room belongs to its tournament's workspace, not to whichever one the visitor last browsed.
  useEntityWorkspace(tournament?.workspace_id, tournament?.discipline);
  const { canAccessPermission } = usePermissions();
  const picture = useTournamentPicture(tournament);
  const community = useWorkspaceStore((state) => state.workspaces.find((item) => item.id === tournament?.workspace_id));
  // The tournament's current draft (active, else the latest): the room is the session's.
  // `?node=` names a formation; without it the room follows the tournament's draft formation, as the overview does.
  const requestedNodeId = useFlowNodeParam(tournament, "formation");
  const formationNodeId = searchParams?.get(FLOW_NODE_PARAM)
    ? requestedNodeId
    : (draftFormationNode(tournament)?.id ?? requestedNodeId);
  const lookup = useQuery({
    queryKey: tournamentQueryKeys.draftBoard(tournament?.id ?? 0, formationNodeId ?? 0),
    queryFn: () => draftService.getTournamentBoard(tournament!.id, formationNodeId!),
    enabled: tournament != null && formationNodeId != null,
    refetchInterval: (query) => (query.state.data == null ? LOOKUP_POLL_MS : false)
  });
  useErrorShown([tournamentQuery.error, lookup.error]);
  const sessionId = lookup.data?.session.id ?? null;
  // The room's own board (the same cache the room patches): once its draft is
  // over or erased, the tournament's next draft is the one to follow. It starts
  // from the lookup's snapshot, so opening the room reads the board once.
  const followed = useDraftBoardQuery(
    sessionId,
    lookup.data ? { board: lookup.data, updatedAt: lookup.dataUpdatedAt } : undefined
  );
  const followedStatus = followed.data?.session.status;
  const followedEnded =
    followed.isError || followedStatus === "completed" || followedStatus === "cancelled";
  const { refetch: refetchLookup } = lookup;
  useEffect(() => {
    if (!followedEnded) return;
    void refetchLookup();
    // ponytail: a poll while the followed draft is over; a tournament-topic "draft created" event would replace it.
    const timer = setInterval(() => void refetchLookup(), LOOKUP_POLL_MS);
    return () => clearInterval(timer);
  }, [followedEnded, refetchLookup]);

  if (tournament && !draftFormationNode(tournament)) {
    redirect(tournamentHref(tournament));
  }

  if (shouldShowInitialDraftSkeleton(tournamentQuery)) {
    return <DraftRoomSkeleton />;
  }

  const initialLoadError = tournamentQuery.isError && !tournament;

  return (
    <>
      <ObjectBackdrop src={picture} kind="field" />
      {initialLoadError || !tournament ? (
        // The same frame the board uses for its own dead ends; the tournament
        // is unknown here, so the way out is the tournament list.
        <DraftStateFrame
          icon={<ShieldAlert className="h-6 w-6 text-[color:var(--aqt-amber)]" />}
          title={t("loadErrorTitle")}
          hint={t("loadErrorHint")}
          back={{ href: "/tournaments", label: t("room.allTournaments") }}
          action={
            <Button variant="outline" onClick={() => tournamentQuery.refetch()}>
              {t("retry")}
            </Button>
          }
        />
      ) : shouldShowInitialDraftSkeleton(lookup) ? (
        <DraftRoomSkeleton />
      ) : lookup.isError && !lookup.data ? (
        <DraftStateFrame
          icon={<ShieldAlert className="h-6 w-6 text-[color:var(--aqt-amber)]" />}
          title={t("loadErrorTitle")}
          hint={t("loadErrorHint")}
          back={{ href: tournamentHref(tournament), label: t("room.back") }}
          action={
            <Button variant="outline" onClick={() => lookup.refetch()}>
              {t("retry")}
            </Button>
          }
        />
      ) : sessionId == null ? (
        <DraftStateFrame
          icon={<ShieldAlert className="h-6 w-6 text-[color:var(--aqt-amber)]" />}
          title={t("emptyTitle")}
          hint={t("emptyHint")}
          back={{ href: tournamentHref(tournament), label: t("room.back") }}
        />
      ) : (
        <DraftBoard
          // A new session is a new draft: its room starts clean.
          key={sessionId}
          sessionId={sessionId}
          owner={{
            workspaceId: tournament.workspace_id,
            discipline: tournament.discipline,
            name: tournament.name,
            href: tournamentHref(tournament),
            logoUrl: tournament.logo_url,
            community,
            divisionGrid: tournament.division_grid_version?.tiers
              ? { tiers: tournament.division_grid_version.tiers }
              : null,
            isOrganizer: canAccessPermission("team.create", tournament.workspace_id)
          }}
        />
      )}
    </>
  );
}
