"use client";

import { useIsFetching, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { useFormatter } from "@/lib/datetime/client";
import { DataTable, type TableCommand } from "@craazzzyyfoxx/admin-kit/data-table";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { FilterBar } from "@craazzzyyfoxx/admin-kit/kit/FilterBar";
import { useFilters, type FilterDef } from "@craazzzyyfoxx/admin-kit/kit/useFilters";
import { useInvalidation } from "@/hooks/useInvalidation";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";
import adminService from "@/services/admin.service";
import { AttachLogDialog } from "./AttachLogDialog";
import {
  LOG_OPERATION_ERROR_CODES,
  getLogFileName,
  getRetryKind,
  retryRequestFor
} from "./logs.helpers";
import { LOG_FILTERS, STATUS_META, formatLogTime, isRetryable, type LogFilter } from "./logs-tab/model";
import { useLogColumns } from "./logs-tab/useLogColumns";
import type { LogBindRequest, LogOperationErrorCode, LogProcessingRecord } from "@/types/admin.types";
import type { Encounter } from "@/types/encounter.types";
import {
  LogUploadDialog,
  type LogUploadHandle
} from "@/components/logs/LogUploadDialog";
import {
  getTournamentWorkspaceQueryKeys,
  invalidateTournamentWorkspace
} from "@/lib/tournament/workspace-query-keys";
import { Spinner } from "@craazzzyyfoxx/admin-kit/ui/spinner";
import { adminQueryKeys } from "@/lib/admin/query-keys";

const PAGE_SIZE = 25;
/**
 * Poll cadence used only while the queue still has work. When nothing is
 * pending the console is driven by the `workspace.logs` invalidation (parser
 * publishes it on every completion), so an idle tab costs no requests — the old
 * console polled every 10s forever.
 */
const ACTIVE_QUEUE_POLL_MS = 10_000;

interface TournamentLogsTabProps {
  /** `null` = every tournament in the workspace. */
  tournamentId: number | null;
  workspaceId: number | null;
  encounters: Encounter[];
  canUploadLogs: boolean;
}

export function TournamentLogsTab({
  tournamentId,
  workspaceId,
  encounters,
  canUploadLogs
}: Readonly<TournamentLogsTabProps>) {
  const t = useTranslations("adminTournament.logs");
  const tx = useTranslations("adminTournament.logsExtra");
  const refusal = useTranslations("adminErrors") as unknown as (code: LogOperationErrorCode) => string;
  const describeError = useDescribeError();
  const format = useFormatter();
  const queryClient = useQueryClient();
  // Scoped to a tournament inside the hub, to the workspace on the
  // cross-tournament browser. Both keys are what realtime and the tab badge
  // address, so nothing here invents a key of its own.
  const historyKey = useMemo(
    () =>
      tournamentId != null
        ? getTournamentWorkspaceQueryKeys(tournamentId).logHistory
        : adminQueryKeys.workspaceLogHistory(workspaceId),
    [tournamentId, workspaceId]
  );

  const statsQuery = useQuery({
    queryKey: [...historyKey, "stats"],
    queryFn: () =>
      tournamentId != null
        ? adminService.getLogStats(tournamentId)
        : adminService.getLogStats(undefined, { workspaceId })
  });
  const stats = statsQuery.data;
  const queueActive = stats != null && stats.pending + stats.processing > 0;
  const isFetching = useIsFetching({ queryKey: historyKey }) > 0;

  // The table owns the page query, so the poll stales it from here. Only while
  // the queue has work: an idle console is driven by `workspace.logs` alone.
  useEffect(() => {
    if (!queueActive) return;
    const timer = setInterval(
      () => void queryClient.invalidateQueries({ queryKey: historyKey }),
      ACTIVE_QUEUE_POLL_MS
    );
    return () => clearInterval(timer);
  }, [queueActive, queryClient, historyKey]);

  // One single-select chip instead of a five-button toggle group, and the
  // choice now lives in the URL: a "show me the failures" link is shareable,
  // which component state could never be.
  const defs = useMemo<FilterDef[]>(
    () => [
      {
        key: "status",
        label: t("status"),
        kind: "single",
        options: LOG_FILTERS.map((filter) => ({
          value: filter,
          label: t(STATUS_META[filter].key),
          // Counts come from the server aggregate, so a chip shows its real size.
          count: stats?.[filter]
        }))
      }
    ],
    [stats, t]
  );
  const filters = useFilters(defs, { shallow: true });
  const rawStatus = String(filters.values.status ?? "");
  const statusFilter = (LOG_FILTERS as readonly string[]).includes(rawStatus)
    ? (rawStatus as LogFilter)
    : null;

  const refreshAll = () => void queryClient.invalidateQueries({ queryKey: historyKey });

  // Parser completions arrive as `workspace.logs`, which stales exactly this
  // console's history key — and the stats query keyed under it. `tournamentId`
  // is what tells the registry which of the two variants of that key exists
  // here: the signal is workspace-wide, the console is mounted per tournament.
  useInvalidation({
    scopeKind: "workspace",
    scopeId: workspaceId,
    tournamentId
  });

  const retryMutation = useMutation({
    // Never rejects: `onSuccess` names the rows that failed.
    meta: { suppressErrorToast: true },
    // Each row is its own request: a done row reparses with the revision captured when the page was read, so
    // a stale, busy or superseded row fails alone and is reported by name.
    mutationFn: async (records: LogProcessingRecord[]) => {
      const results = await Promise.allSettled(
        records.map((record) => adminService.retryLogRecord(record.id, retryRequestFor(record)))
      );
      return results.flatMap((result, index) =>
        result.status === "rejected" ? [{ record: records[index]!, reason: result.reason }] : []
      );
    },
    onSuccess: (failures, records) => {
      const ok = records.length - failures.length;
      if (failures.length > 0) {
        notify.error(tx("retryPartial", { ok, total: records.length }), {
          description: (
            <ul className="list-disc pl-4">
              {failures.map(({ record, reason }) => (
                <li key={record.id}>{`${getLogFileName(record.filename)}: ${describeError(reason).message}`}</li>
              ))}
            </ul>
          )
        });
      } else if (records.some((record) => getRetryKind(record) === "reparse")) {
        notify.success(tx("retryProcessed", { count: ok }));
      } else {
        notify.success(ok === 1 ? t("retryQueuedSingle") : t("retryQueuedPlural", { count: ok }));
      }
      refreshAll();
    }
  });

  const processAllLogsMutation = useMutation({
    meta: { errorTitle: t("processS3Error") },
    mutationFn: () => adminService.processAllTournamentLogs(tournamentId!),
    onSuccess: () => {
      notify.success(t("processS3Queued"));
      refreshAll();
    }
  });

  const [attachTarget, setAttachTarget] = useState<LogProcessingRecord | null>(null);
  const attachMutation = useMutation({
    // The dialog says it.
    meta: { suppressErrorToast: true },
    mutationFn: ({ recordId, encounterId, encounterGameId }: {
      recordId: number; encounterId: number; encounterGameId: number;
    }) => adminService.retryLogRecord(recordId, {
      encounter_id: encounterId,
      encounter_game_id: encounterGameId
    }),
    onSuccess: () => {
      notify.success(t("attachedQueued"));
      setAttachTarget(null);
      refreshAll();
    }
  });

  const bindMutation = useMutation({
    meta: { suppressErrorToast: true },
    mutationFn: ({ recordId, request }: { recordId: number; request: LogBindRequest }) =>
      adminService.bindLogRecord(recordId, request),
    onSuccess: (job) => {
      if (job.status === "done") {
        notify.success(tx("bound"));
      } else {
        const code = LOG_OPERATION_ERROR_CODES.find((known) => known === job.error?.code);
        notify.error(tx("boundNotDone", { status: t(STATUS_META[job.status].key) }), {
          description: code && refusal(code)
        });
      }
      setAttachTarget(null);
    },
    // Refused, the operator's view may be stale: re-read the list and the game's occupancy before another attempt.
    onSettled: refreshAll
  });
  const attachError = attachMutation.error ?? bindMutation.error;
  const { reset: resetAttach } = attachMutation;
  const { reset: resetBind } = bindMutation;
  const openAttach = useCallback(
    (record: LogProcessingRecord | null) => {
      resetAttach();
      resetBind();
      setAttachTarget(record);
    },
    [resetAttach, resetBind]
  );

  const columns = useLogColumns({
    noEncounters: tournamentId != null && encounters.length === 0,
    onRetry: retryMutation.mutate,
    onAttach: openAttach
  });

  const uploadRef = useRef<LogUploadHandle>(null);
  const commands: TableCommand[] = [
    {
      id: "upload",
      label: t("upload"),
      onSelect: () => uploadRef.current?.open(),
      hidden: !(canUploadLogs && tournamentId != null)
    },
    // Both endpoints are per tournament, so the workspace-wide console reads
    // without offering them.
    {
      id: "process-s3",
      label: t("processS3"),
      onSelect: () => processAllLogsMutation.mutate(),
      hidden: tournamentId == null,
      pending: processAllLogsMutation.isPending,
      disabled: processAllLogsMutation.isPending
    },
    {
      id: "refresh",
      label: t("refresh"),
      icon: RefreshCw,
      onSelect: refreshAll,
      pending: isFetching,
      disabled: isFetching
    }
  ];

  return (
    <>
      <div className="flex flex-col gap-3">
        {/* N failed -> Show failed (§15): the failures are the work on this tab. */}
        {stats && stats.failed > 0 && statusFilter !== "failed" ? (
          <Alert>
            <AlertDescription className="flex flex-wrap items-center justify-between gap-2">
              <span>{t("failedToProcess", { count: stats.failed })}</span>
              <Button
                variant="outline"
                size="sm"
                className="shrink-0"
                onClick={() => filters.set("status", "failed")}
              >
                {t("showFailed")}
              </Button>
            </AlertDescription>
          </Alert>
        ) : null}
        <DataTable<LogProcessingRecord>
          columns={columns}
          getRowId={(record) => String(record.id)}
          initialPageSize={PAGE_SIZE}
          filterKey={filters.filterKey}
          cellAlign="top"
          searchPlaceholder={t("search")}
          emptyMessage={
            statusFilter != null
              ? tx("noStatusLogs")
              : tournamentId != null
                ? tx("noTournamentLogs")
                : tx("noWorkspaceLogs")
          }
          queryKey={(page, search, pageSize) => [
            ...historyKey,
            "list",
            statusFilter ?? "all",
            search.trim(),
            page,
            pageSize
          ]}
          queryFn={async (page, search, pageSize) => {
            const response = await adminService.getLogHistory(tournamentId ?? undefined, {
              limit: pageSize,
              offset: (page - 1) * pageSize,
              status: statusFilter ?? undefined,
              search: search.trim(),
              ...(tournamentId == null && { workspaceId })
            });
            return { results: response.items, total: response.total, page, per_page: pageSize };
          }}
          enableRowSelection={(row) => isRetryable(row.original)}
          bulkActions={(selected, clearSelection) => (
            <Button
              variant="outline"
              size="sm"
              disabled={retryMutation.isPending || !selected.some(isRetryable)}
              onClick={() => {
                const retryable = selected.filter(isRetryable);
                if (retryable.length > 0) {
                  retryMutation.mutate(retryable, { onSuccess: clearSelection });
                }
              }}
            >
              {retryMutation.isPending ? <Spinner /> : null}
              {tx("retrySelected", { count: selected.length })}
            </Button>
          )}
          toolbar={<FilterBar defs={defs} filters={filters} />}
          summary={
            stats
              ? stats.last_created_at
                ? tx("summaryNewest", {
                    count: stats.total,
                    average: stats.avg_duration_seconds?.toFixed(1) ?? "none",
                    time: formatLogTime(format, stats.last_created_at)
                  })
                : tx("summary", {
                    count: stats.total,
                    average: stats.avg_duration_seconds?.toFixed(1) ?? "none"
                  })
              : null
          }
          commands={commands}
        />
      </div>
      {canUploadLogs && tournamentId != null ? (
        <LogUploadDialog
          ref={uploadRef}
          scope={{ tournamentId }}
          encounters={encounters}
          onUploaded={() => {
            invalidateTournamentWorkspace(queryClient, tournamentId);
            refreshAll();
          }}
        />
      ) : null}
      {attachTarget ? (
        <AttachLogDialog
          key={attachTarget.id}
          record={attachTarget}
          encounters={encounters.filter((encounter) =>
            attachTarget.tournament_id == null || encounter.tournament_id === attachTarget.tournament_id
          )}
          pickTournament={tournamentId == null}
          historyKey={historyKey}
          workspaceId={workspaceId}
          isPending={attachMutation.isPending || bindMutation.isPending}
          errorMessage={attachError ? describeError(attachError).message : undefined}
          onAttach={(encounterId, encounterGameId) =>
            attachMutation.mutate({ recordId: attachTarget.id, encounterId, encounterGameId })
          }
          onBind={(request) => bindMutation.mutate({ recordId: attachTarget.id, request })}
          onClose={() => openAttach(null)}
        />
      ) : null}
    </>
  );
}
