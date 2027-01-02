"use client";

import { useQueries, type UseQueryResult } from "@tanstack/react-query";

import { useAuthProfile } from "@/hooks/useAuthProfile";
import { currentRegistrationNode, isCheckInOpen, nodesOfKind } from "@/lib/tournament/flow-nodes";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import registrationService from "@/services/registration.service";
import type { TournamentFlowNode } from "@/types/flow.types";
import type { Registration } from "@/types/registration.types";
import type { Tournament } from "@/types/tournament.types";

type NodeTournament = Pick<Tournament, "id" | "workspace_id" | "flow_nodes">;

/**
 * The registration node the viewer's own entry, check-in and team panel bind to, for each tournament in order:
 * `currentRegistrationNode`, but with the signed-in viewer's entries in `check_in` nodes taken into account, so a Day 1
 * entrant still checks in while Day 2 is `open`. Of several nodes in check-in, the one still waiting for the viewer goes
 * first. A tournament with one registration node needs no lookup. The probes share the my-registration cache keys;
 * `probes` are the lookups `node` was picked by, for a caller that has to know whether they answered.
 */
export function useViewerRegistrationNodes(
  tournaments: readonly NodeTournament[]
): { node: TournamentFlowNode | null; probes: UseQueryResult<Registration | null>[] }[] {
  const { user, status } = useAuthProfile();
  const authenticated = status === "authenticated" && user !== null;
  const probes = tournaments.flatMap((tournament) => {
    const nodes = nodesOfKind(tournament, "registration");
    return authenticated && nodes.length > 1
      ? nodes.filter((node) => node.status === "check_in").map((node) => ({ tournament, node }))
      : [];
  });
  const entries = useQueries({
    queries: probes.map(({ tournament, node }) => ({
      queryKey: tournamentQueryKeys.registration(tournament.workspace_id, tournament.id, node.id),
      queryFn: () => registrationService.getMyRegistration(tournament.id, node.id)
    }))
  });

  return tournaments.map((tournament) => {
    const probed = probes
      .map(({ tournament: owner, node }, index) => ({ owner, node, entry: entries[index] }))
      .filter(({ owner }) => owner === tournament);
    const reads = probed.map(({ entry }) => entry);
    // Decided once, on all the answers: a node picked off the first one could change under an open dialog.
    if (reads.some((entry) => entry.isPending))
      return { node: currentRegistrationNode(tournament), probes: reads };
    const waiting = probed.find(
      ({ node, entry }) =>
        entry.data?.status === "approved" && entry.data.checked_in !== true && isCheckInOpen(node)
    );
    const node = currentRegistrationNode(
      tournament,
      waiting
        ? [waiting.node.id]
        : probed.filter(({ entry }) => entry.data).map((probe) => probe.node.id)
    );
    return { node, probes: reads };
  });
}

export function useViewerRegistrationNode(tournament: NodeTournament): TournamentFlowNode | null {
  return useViewerRegistrationNodes([tournament])[0].node;
}
