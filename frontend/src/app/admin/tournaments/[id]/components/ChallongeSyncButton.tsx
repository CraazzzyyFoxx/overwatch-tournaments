"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { RefreshCw } from "lucide-react";

import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { Tooltip, TooltipContent, TooltipTrigger } from "@craazzzyyfoxx/admin-kit/ui/tooltip";
import { useFormatter } from "@/lib/datetime/client";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { invalidateTournamentWorkspace } from "@/lib/tournament/workspace-query-keys";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import adminService from "@/services/admin.service";

const DATE_TIME = { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" } as const;

/**
 * The hub header's Challonge import, with the plan's request quota in its tooltip.
 *
 * Challonge reports nothing about the quota until it is spent, so the numbers are the backend's own count
 * (`challonge_budget`): an import that would not fit, or a quota Challonge says is spent, disables the button and the
 * tooltip says until when. Failures surface through the global MutationCache toast.
 */
export function ChallongeSyncButton({ tournamentId }: Readonly<{ tournamentId: number }>) {
  const t = useTranslations("adminTournament.hubActions.challongeSync");
  const format = useFormatter();
  const queryClient = useQueryClient();

  const budgetQuery = useQuery({
    queryKey: adminQueryKeys.challongeBudget(tournamentId),
    queryFn: () => adminService.challongeBudget(tournamentId),
    // The tooltip degrades to "unknown"; a toast for a hint would be noise.
    meta: { suppressErrorToast: true }
  });
  // Same key and limit as the settings card's log, so the two share one read.
  const logQuery = useQuery({
    queryKey: adminQueryKeys.challongeSyncLog(tournamentId),
    queryFn: () => adminService.challongeSyncLog(tournamentId, 20),
    meta: { suppressErrorToast: true }
  });

  const refreshAfterImport = () => {
    void queryClient.invalidateQueries({ queryKey: adminQueryKeys.challongeBudget(tournamentId) });
    void queryClient.invalidateQueries({ queryKey: adminQueryKeys.challongeSyncLog(tournamentId) });
  };
  const mutation = useMutation({
    meta: { errorTitle: t("error") },
    mutationFn: () => adminService.challongeImport(tournamentId),
    onSuccess: (stats) => {
      refreshAfterImport();
      invalidateTournamentWorkspace(queryClient, tournamentId);
      notify.success(t("done", { count: Number(stats.matches_synced ?? 0) }));
    },
    onError: refreshAfterImport
  });

  const budget = budgetQuery.data;
  const spentUntil = budget?.spent_until ? new Date(budget.spent_until) : null;
  const blocked = budget != null && budget.remaining < budget.import_cost;
  const lastImport = logQuery.data?.find((entry) => entry.direction === "import");

  const button = (
    <Button
      variant="outline"
      size="sm"
      disabled={mutation.isPending || blocked}
      onClick={() => mutation.mutate()}
    >
      {mutation.isPending ? <Spinner /> : <RefreshCw aria-hidden />}
      {t("label")}
    </Button>
  );

  return (
    <Tooltip>
      {/* A disabled button fires no pointer events: the span keeps the tooltip reachable, by keyboard too. */}
      <TooltipTrigger asChild>{blocked ? <span tabIndex={0}>{button}</span> : button}</TooltipTrigger>
      <TooltipContent className="max-w-72 space-y-0.5">
        {budget ? (
          <>
            <p className="tabular-nums">
              {t("remaining", { remaining: budget.remaining, limit: budget.limit, days: budget.window_days })}
            </p>
            {spentUntil ? (
              <p className="text-warning">{t("spentUntil", { date: format.dateTime(spentUntil, DATE_TIME) })}</p>
            ) : null}
            <p className="text-muted-foreground tabular-nums">{t("cost", { count: budget.import_cost })}</p>
          </>
        ) : (
          <p>{t("unknown")}</p>
        )}
        {lastImport ? (
          <p className="text-muted-foreground">
            {t("lastImport", { date: format.dateTime(new Date(lastImport.created_at), DATE_TIME) })}
          </p>
        ) : null}
      </TooltipContent>
    </Tooltip>
  );
}
