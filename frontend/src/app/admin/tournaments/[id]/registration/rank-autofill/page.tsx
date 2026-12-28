"use client";

import dynamic from "next/dynamic";
import { useParams } from "next/navigation";
import { useState } from "react";
import { useTranslations } from "next-intl";
import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";

import { FlowNodeSelect } from "@/components/kit/FlowNodeSelect";
import { FLOW_NODE_PARAM, useFlowNodeParam } from "@/hooks/useFlowNodeParam";
import { useQueryParams } from "@/hooks/useQueryParams";

import { tabFallback, useHubTournamentQuery } from "../../hubQueries";

// D25: the rank-autofill tool lives in a neutral place and is rendered by both
// this hub sub-route (tournament from the path) and the legacy balancer route
// (tournament from the query) until T14 retires the latter.
const RankAutofillPage = dynamic(
  () => import("@/components/balancer/rank-autofill/RankAutofillPage"),
  { loading: () => tabFallback }
);

export default function RankAutofillSubRoutePage() {
  const params = useParams<{ id: string }>();
  const tournamentId = Number(params.id);
  // The tool fills the ranks of one registration node's entries.
  const tournament = useHubTournamentQuery(tournamentId).data;
  const registrationNodeId = useFlowNodeParam(tournament, "registration");
  const { setParams } = useQueryParams();
  const t = useTranslations("rankAutofill");
  const [unsaved, setUnsaved] = useState(false);
  // The node picked while there were typed ranks to lose; a link away asks the same through the page's save bar.
  const [pendingNodeId, setPendingNodeId] = useState<number | null>(null);
  const openNode = (nodeId: number) => setParams({ [FLOW_NODE_PARAM]: nodeId });

  return (
    <div className="space-y-4">
      <FlowNodeSelect
        tournament={tournament}
        kind="registration"
        value={registrationNodeId}
        onChange={unsaved ? setPendingNodeId : openNode}
      />
      <RankAutofillPage
        tournamentId={Number.isFinite(tournamentId) && tournamentId > 0 ? tournamentId : null}
        registrationNodeId={registrationNodeId}
        onUnsavedChange={setUnsaved}
      />
      <ConfirmDialog
        open={pendingNodeId !== null}
        onOpenChange={(open) => (open ? undefined : setPendingNodeId(null))}
        intent={{
          title: t("leaveTitle"),
          description: t("leaveDescription"),
          confirmLabel: t("leaveConfirm"),
          tone: "warning"
        }}
        onConfirm={() => {
          setPendingNodeId(null);
          if (pendingNodeId !== null) openNode(pendingNodeId);
        }}
      />
    </div>
  );
}
