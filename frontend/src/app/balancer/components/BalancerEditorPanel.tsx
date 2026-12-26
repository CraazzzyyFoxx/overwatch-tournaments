import type { ReactNode } from "react";
import { useTranslations } from "next-intl";

import type { InternalBalancePayload } from "@/types/balancer-admin.types";
import type { DivisionGrid } from "@/types/workspace.types";
import type { RoleOntology } from "@/lib/roster/ontology";

import { BalanceEditor } from "@/components/balancer/BalanceEditor";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { PageStateCard } from "@/components/ui/page-state-card";

import { BalancerSetupChecklist } from "./BalancerSetupChecklist";
import type { BalanceVariant } from "@/components/balancer/workspace-helpers";

type BalancerEditorPanelProps = {
  activeVariant: BalanceVariant | null;
  /** The pool or the saved balance is still being read: too early to say what is left to do. */
  isLoading: boolean;
  /** Set when one of them could not be read: without it "run the balancer" would be said over a saved balance. */
  onRetry?: () => void;
  /** Why it could not be read. */
  error?: unknown;
  /** What the organizer has to know first. It scrolls away with the teams: pinned, it took their room on a laptop. */
  notices?: ReactNode;
  divisionGrid: DivisionGrid;
  ontology: RoleOntology | null;
  selectedPlayerId: number | null;
  poolPlayerCount: number;
  invalidPlayerCount: number;
  canRunBalance: boolean;
  isRunPending: boolean;
  realtimeTopic?: string | null;
  currentUserId?: number | null;
  workspaceId?: number | null;
  onChangePayload: (payload: InternalBalancePayload) => void;
  onSelectPlayer: (playerId: number | null) => void;
  onBrowseExcluded: () => void;
  onReviewConflicts: () => void;
  onRunBalance: () => void;
};

export function BalancerEditorPanel({
  activeVariant,
  isLoading,
  onRetry,
  error,
  notices,
  divisionGrid,
  ontology,
  selectedPlayerId,
  poolPlayerCount,
  invalidPlayerCount,
  canRunBalance,
  isRunPending,
  realtimeTopic = null,
  currentUserId = null,
  workspaceId = null,
  onChangePayload,
  onSelectPlayer,
  onBrowseExcluded,
  onReviewConflicts,
  onRunBalance
}: Readonly<BalancerEditorPanelProps>) {
  const tCommon = useTranslations("common");
  if (!activeVariant && onRetry) {
    return (
      <PageStateCard
        state="error"
        title={tCommon("loadError")}
        error={error}
        actionLabel={tCommon("retry")}
        onAction={onRetry}
        className="flex-1"
      />
    );
  }
  if (!activeVariant && isLoading) return <Skeleton className="min-h-80 flex-1 rounded-xl" />;
  if (!activeVariant) {
    return (
      <>
        {notices}
        <Card className="flex min-h-0 flex-1 flex-col p-4">
          <BalancerSetupChecklist
            poolPlayerCount={poolPlayerCount}
            invalidPlayerCount={invalidPlayerCount}
            canRunBalance={canRunBalance}
            isRunPending={isRunPending}
            onBrowseExcluded={onBrowseExcluded}
            onReviewConflicts={onReviewConflicts}
            onRunBalance={onRunBalance}
          />
        </Card>
      </>
    );
  }
  // The teams stand on the page's own ground: each is a card already, and a card around them took 32px of every row.
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1">
      {notices}
      <BalanceEditor
        value={activeVariant.payload}
        onChange={onChangePayload}
        divisionGrid={divisionGrid}
        ontology={ontology}
        selectedPlayerId={selectedPlayerId}
        onSelectPlayer={onSelectPlayer}
        realtimeTopic={realtimeTopic}
        currentUserId={currentUserId}
        workspaceId={workspaceId}
      />
    </div>
  );
}
