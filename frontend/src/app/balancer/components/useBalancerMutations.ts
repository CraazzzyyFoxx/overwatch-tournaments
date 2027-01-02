"use client";

import type { QueryClient } from "@tanstack/react-query";
import { useMutation } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import type React from "react";
import type { JobAction } from "./useBalancerJob";
import { parseImportedBalancePayload } from "./balance-import";
import { sanitizeBalancerConfig } from "./balancer-config-helpers";
import { upsertSavedVariant } from "./balancer-page-selectors";
import {
  buildVariantFromSavedBalance,
  type BalanceVariant
} from "@/components/balancer/workspace-helpers";
import type { PlayerValidationState } from "@/components/balancer/balancer-page-helpers";
import {
  buildRegistrationUpdateFromPlayerPayload,
  RatedDimensionUnknownError
} from "@/components/balancer/registration-update-payload";
import balancerAdminService from "@/services/balancer-admin.service";
import balancerService from "@/services/balancer.service";
import type {
  AdminRegistration,
  AdminRegistrationUpdateInput,
  BalanceExportResponse,
  BalancerPlayerRecord,
  BalancerPlayerUpdateInput,
  BalanceSaveInput,
  SavedBalance
} from "@/types/balancer-admin.types";
import type { BalancerConfig, BalancerConfigResponse } from "@/types/balancer.types";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import { balancerQueryKeys } from "@/lib/balancer/query-keys";
import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import { settleAll } from "@/lib/settle-all";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { WordedError } from "@/lib/worded-error";

type UseBalancerMutationsOptions = {
  tournamentId: number | null;
  /** The formation node the balance, its config and the exports belong to; `null` while the tournament loads. */
  formationNodeId: number | null;
  /** Every registration node feeding the formation, newest first; a write goes to the node its row came from. */
  registrationNodeIds: readonly number[];
  workspaceId: number | null;
  queryClient: QueryClient;
  dispatchJob: React.Dispatch<JobAction>;
  setEditingPlayerId: (id: number | null) => void;
  setVariants: React.Dispatch<React.SetStateAction<BalanceVariant[]>>;
  setActiveVariantId: React.Dispatch<React.SetStateAction<string | null>>;
  excludeInvalidPlayers: boolean;
  invalidPlayerStates: PlayerValidationState[];
  readyPlayers: BalancerPlayerRecord[];
  poolPlayers: BalancerPlayerRecord[];
  selectedPreset: string;
  balancerConfigData: BalancerConfigResponse | undefined;
  draftConfig: BalancerConfig;
  isConfigDirty: boolean;
  onTournamentConfigSaved: (config: BalancerConfig) => void;
  activeVariant: BalanceVariant | null;
  /** The owner game's slot codes (role codes and the open slot) a balance file may carry; `null` while its roles load. */
  slotCodes: readonly string[] | null;
  /** The owner game's rated role dimension a player-sheet save writes its role entries in; `null` while its roles load. */
  ratedDimension: string | null;
  /**
   * Called once a balance job is created so the realtime layer can attach the
   * run-local context (skipped count, config) to the eventual `succeeded`
   * event. The variants themselves are applied by the realtime handler so the
   * initiator and every other viewer share one code path.
   */
  onJobCreated: (
    jobId: string,
    context: { skipped: number; config: BalancerConfig | undefined }
  ) => void;
};

type FlowStepStatus = "pending" | "running" | "succeeded" | "failed";
type FlowStageReporter = (stepId: string, status: FlowStepStatus) => void;

type ExportToTournamentVariables = {
  onStageChange?: FlowStageReporter;
};

type ImportBalanceVariables = {
  file: File;
  onStageChange?: FlowStageReporter;
};

/** An entry's status before a change, with the node it is in: by the time of an undo the pool may show another one. */
type PriorStatus = {
  id: number;
  tournamentId: number;
  nodeId: number;
  status: AdminRegistration["balancer_status"];
  reason: string | null;
};

type ExportToTournamentResult = {
  exportResult: BalanceExportResponse;
};

async function runReportedStage<T>(
  stepId: string,
  onStageChange: FlowStageReporter | undefined,
  action: () => Promise<T>
): Promise<T> {
  onStageChange?.(stepId, "running");
  try {
    const result = await action();
    onStageChange?.(stepId, "succeeded");
    return result;
  } catch (error) {
    onStageChange?.(stepId, "failed");
    throw error;
  }
}

/**
 * Single-registration mutation responses are serialized without the per-role
 * OW-rank snapshot join (and profile-visibility check) the list endpoint
 * performs, so merge the fresh row into the cached list while preserving the
 * list-only enrichment fields instead of dropping them until the next refetch.
 */
function mergeRegistrationForCache(
  existing: AdminRegistration,
  fresh: AdminRegistration
): AdminRegistration {
  const previousOwRankByRole = new Map(
    existing.roles.map((role) => [role.role, role.ow_rank_value])
  );
  return {
    ...fresh,
    profiles_open: fresh.profiles_open ?? existing.profiles_open,
    tournament_history: existing.tournament_history,
    tournament_history_count: existing.tournament_history_count,
    roles: fresh.roles.map((role) => ({
      ...role,
      ow_rank_value: role.ow_rank_value ?? previousOwRankByRole.get(role.role) ?? null
    }))
  };
}

export function useBalancerMutations({
  tournamentId,
  formationNodeId,
  registrationNodeIds,
  workspaceId,
  queryClient,
  dispatchJob,
  setEditingPlayerId,
  setVariants,
  setActiveVariantId,
  excludeInvalidPlayers,
  invalidPlayerStates,
  readyPlayers,
  poolPlayers,
  selectedPreset,
  balancerConfigData,
  draftConfig,
  isConfigDirty,
  onTournamentConfigSaved,
  activeVariant,
  onJobCreated,
  slotCodes,
  ratedDimension
}: UseBalancerMutationsOptions) {
  const t = useTranslations("balancerTool.page");
  const tImport = useTranslations("balancerTool.page.importErrors");
  const tActions = useTranslations("registrationsAdmin.actions");
  const invalidateRegistrations = () =>
    queryClient.invalidateQueries({ queryKey: balancerQueryKeys.registrations(tournamentId) });

  /** The node of the entry the pool shows for this profile: the first (newest) node whose cached list has it. */
  const nodeOf = (playerId: number): number =>
    registrationNodeIds.find((nodeId) =>
      queryClient
        .getQueryData<AdminRegistration[]>(balancerQueryKeys.registrations(tournamentId, nodeId))
        ?.some((row) => row.id === playerId)
    ) ?? (registrationNodeIds[0] as number);

  /**
   * Merge a mutation response row into the cached registrations list instead
   * of blocking on a refetch of the whole (expensive) list endpoint. The
   * realtime `balancer.registrations_changed` echo still reconciles the list
   * in the background for every viewer.
   */
  const patchRegistrationInCache = (fresh: AdminRegistration) => {
    queryClient.setQueriesData<AdminRegistration[]>(
      { queryKey: balancerQueryKeys.registrations(tournamentId) },
      (current) =>
        current?.map((existing) =>
          existing.id === fresh.id && existing.registration_node_id === fresh.registration_node_id
            ? mergeRegistrationForCache(existing, fresh)
            : existing
        )
    );
  };

  /** What a status change replaces, read before it is sent: the answer carries only the new status. */
  const priorStatuses = (playerIds: number[]): PriorStatus[] =>
    playerIds.flatMap((id) => {
      const nodeId = nodeOf(id);
      const row = queryClient
        .getQueryData<AdminRegistration[]>(balancerQueryKeys.registrations(tournamentId, nodeId))
        ?.find((registration) => registration.id === id);
      return row && tournamentId !== null
        ? { id, tournamentId, nodeId, status: row.balancer_status, reason: row.exclude_reason }
        : [];
    });

  const undoStatusMutation = useMutation({
    mutationFn: async (prior: PriorStatus[]) => {
      // `ready` and `incomplete` are the server's own reading of the ranks: both come back by joining the pool.
      const isPooled = ({ status }: PriorStatus) => status === "ready" || status === "incomplete";
      const groups = new Map<string, PriorStatus[]>();
      for (const entry of prior) {
        const key = JSON.stringify([entry.nodeId, ...(isPooled(entry) ? [] : [entry.status, entry.reason])]);
        groups.set(key, [...(groups.get(key) ?? []), entry]);
      }
      const results = await settleAll(
        [...groups.values()].map((entries) => {
          const [first] = entries as [PriorStatus];
          const ids = entries.map(({ id }) => id);
          return isPooled(first)
            ? balancerAdminService.bulkAddToBalancer(first.tournamentId, first.nodeId, ids)
            : balancerAdminService.bulkSetBalancerStatus(first.tournamentId, first.nodeId, {
                registration_ids: ids,
                balancer_status: first.status,
                exclude_reason: first.reason
              });
        })
      );
      return results.reduce((sum, result) => sum + result.updated, 0);
    },
    onSuccess: (count) => {
      notify.success(t("toasts.statusUndone", { count }));
    },
    onSettled: () => void invalidateRegistrations(),
    meta: { errorTitle: t("failed.undoStatus") }
  });

  const undoAction = (prior: PriorStatus[] | undefined) =>
    prior?.length
      ? { duration: 8000, action: { label: tActions("undo"), onClick: () => undoStatusMutation.mutate(prior) } }
      : undefined;

  const updatePlayerMutation = useMutation({
    mutationFn: async ({
      playerId,
      payload
    }: {
      playerId: number;
      payload: BalancerPlayerUpdateInput;
    }) => {
      const cachedRegistrations = queryClient.getQueryData<AdminRegistration[]>(
        balancerQueryKeys.registrations(tournamentId, nodeOf(playerId))
      );
      const existingReg = cachedRegistrations?.find((r) => r.id === playerId);
      let registrationPatch: AdminRegistrationUpdateInput;
      try {
        registrationPatch = buildRegistrationUpdateFromPlayerPayload(
          payload,
          existingReg?.roles,
          ratedDimension
        );
      } catch (error) {
        throw error instanceof RatedDimensionUnknownError
          ? new WordedError(t("errors.ratedDimensionUnknown"))
          : error;
      }
      let updated: AdminRegistration | null = null;
      if (Object.keys(registrationPatch).length > 0) {
        updated = await balancerAdminService.updateRegistration(
          playerId,
          nodeOf(playerId),
          registrationPatch
        );
      }
      if (payload.is_in_pool === true) {
        updated = await balancerAdminService.includeInBalancer(playerId, nodeOf(playerId));
      }
      return updated;
    },
    onSuccess: async (updated) => {
      setEditingPlayerId(null);
      if (updated) {
        patchRegistrationInCache(updated);
      } else {
        await invalidateRegistrations();
      }
      notify.success(t("toasts.registrationUpdated"));
    },
    // The roles may be saved and only the move into the pool refused.
    onError: () => void invalidateRegistrations(),
    meta: { errorTitle: t("failed.player"), errorRow: ({ playerId }: { playerId: number }) => playerId }
  });

  const setPlayerPoolMembershipMutation = useMutation({
    mutationFn: ({ playerId, isInPool }: { playerId: number; isInPool: boolean }) =>
      isInPool
        ? balancerAdminService.includeInBalancer(playerId, nodeOf(playerId))
        : balancerAdminService.setBalancerStatus(
            playerId,
            nodeOf(playerId),
            "excluded",
            "manual_exclusion"
          ),
    onMutate: ({ playerId }) => priorStatuses([playerId]),
    onSuccess: (registration, variables, prior) => {
      patchRegistrationInCache(registration);
      if (variables.isInPool) {
        notify.success(
          registration.balancer_status === "ready"
            ? t("toasts.registrationReady")
            : t("toasts.registrationIncomplete"),
          undoAction(prior)
        );
      } else {
        notify.success(t("toasts.registrationExcluded"), undoAction(prior));
      }
    },
    meta: {
      errorTitle: ({ isInPool }: { isInPool: boolean }) => t(isInPool ? "failed.include" : "failed.exclude"),
      errorRow: ({ playerId }: { playerId: number }) => playerId
    }
  });

  const setBalancerStatusMutation = useMutation({
    mutationFn: ({ playerId, balancerStatus }: { playerId: number; balancerStatus: string }) =>
      balancerAdminService.setBalancerStatus(playerId, nodeOf(playerId), balancerStatus),
    onMutate: ({ playerId }) => priorStatuses([playerId]),
    onSuccess: (registration, _variables, prior) => {
      patchRegistrationInCache(registration);
      notify.success(t("toasts.statusUpdated"), undoAction(prior));
    },
    meta: { errorTitle: t("failed.status"), errorRow: ({ playerId }: { playerId: number }) => playerId }
  });

  const bulkPoolMembershipMutation = useMutation({
    mutationFn: async ({ playerIds, isInPool }: { playerIds: number[]; isInPool: boolean }) => {
      if (!tournamentId || registrationNodeIds.length === 0) throw new WordedError(t("errors.noTournament"));
      // Each bulk endpoint takes one node, so the ids go out grouped by the node their entry lives in.
      const byNode = new Map<number, number[]>();
      for (const id of playerIds) {
        const nodeId = nodeOf(id);
        byNode.set(nodeId, [...(byNode.get(nodeId) ?? []), id]);
      }
      const results = await settleAll(
        [...byNode].map(([nodeId, ids]) =>
          isInPool
            ? balancerAdminService.bulkAddToBalancer(tournamentId, nodeId, ids)
            : balancerAdminService.bulkSetBalancerStatus(tournamentId, nodeId, {
                registration_ids: ids,
                balancer_status: "excluded",
                exclude_reason: "manual_exclusion"
              })
        )
      );
      return { updated: results.reduce((sum, result) => sum + result.updated, 0), isInPool };
    },
    onMutate: ({ playerIds }) => priorStatuses(playerIds),
    onSuccess: (result, _variables, prior) => {
      notify.success(
        t(result.isInPool ? "toasts.bulkIncluded" : "toasts.bulkExcluded", { count: result.updated }),
        // The server skips an entry that is not approved.
        result.updated > 0 ? undoAction(prior) : undefined
      );
    },
    // The bulk endpoint returns counters only, so a per-row cache patch is impossible: the list is read again in the
    // background, after a failure too, because another node's part may have gone through.
    onSettled: () => void invalidateRegistrations(),
    meta: {
      errorTitle: ({ isInPool }: { isInPool: boolean }) => t(isInPool ? "failed.bulkInclude" : "failed.bulkExclude")
    }
  });

  const bulkBalancerStatusMutation = useMutation({
    mutationFn: async ({
      playerIds,
      balancerStatus
    }: {
      playerIds: number[];
      balancerStatus: string;
    }) => {
      const registrations = await settleAll(
        playerIds.map((playerId) =>
          balancerAdminService.setBalancerStatus(playerId, nodeOf(playerId), balancerStatus)
        )
      );
      return { updated: registrations.length, registrations };
    },
    onMutate: ({ playerIds }) => priorStatuses(playerIds),
    onSuccess: (result, _variables, prior) => {
      result.registrations.forEach(patchRegistrationInCache);
      notify.success(t("toasts.bulkStatusUpdated", { count: result.updated }), undoAction(prior));
    },
    // One request per player: some may have gone through.
    onError: () => void invalidateRegistrations(),
    meta: { errorTitle: t("failed.bulkStatus") }
  });

  const invalidateTournamentExportQueries = async () => {
    if (!tournamentId) {
      return;
    }

    await Promise.all([
      queryClient.invalidateQueries({
        queryKey: balancerQueryKeys.publicBalance(tournamentId, formationNodeId)
      }),
      queryClient.invalidateQueries({ queryKey: adminQueryKeys.tournament(tournamentId) }),
      queryClient.invalidateQueries({ queryKey: adminQueryKeys.tournamentTeams(tournamentId) }),
      queryClient.invalidateQueries({
        queryKey: adminQueryKeys.tournamentStandings(tournamentId)
      }),
      queryClient.invalidateQueries({
        queryKey: adminQueryKeys.tournamentEncounters(tournamentId)
      }),
      queryClient.invalidateQueries({ queryKey: tournamentQueryKeys.list() }),
      queryClient.invalidateQueries({ queryKey: tournamentQueryKeys.teamsAll() }),
      queryClient.invalidateQueries({ queryKey: tournamentQueryKeys.standingsAll() }),
      queryClient.invalidateQueries({ queryKey: encounterQueryKeys.all() }),
      queryClient.invalidateQueries({ queryKey: tournamentQueryKeys.standings(tournamentId) }),
      queryClient.invalidateQueries({ queryKey: tournamentQueryKeys.encounters(tournamentId) }),
      ...(workspaceId != null
        ? [
            queryClient.invalidateQueries({ queryKey: tournamentQueryKeys.standings(tournamentId, workspaceId) }),
            queryClient.invalidateQueries({
              queryKey: tournamentQueryKeys.encounters(tournamentId, workspaceId)
            })
          ]
        : [])
    ]);
  };

  const buildActiveBalanceSaveInput = (): BalanceSaveInput => {
    if (!tournamentId || !activeVariant) {
      throw new WordedError(t("errors.noBalance"));
    }

    if (activeVariant.payload.teams.length === 0) {
      throw new WordedError(t("errors.noTeams"));
    }

    const sanitizedDraftConfig = sanitizeBalancerConfig(draftConfig);
    const config =
      activeVariant.config ??
      (Object.keys(sanitizedDraftConfig).length > 0
        ? sanitizedDraftConfig
        : (balancerConfigData?.presets[selectedPreset] ?? balancerConfigData?.defaults)) ??
      null;

    return {
      config_json: config as Record<string, unknown> | null,
      result_json: activeVariant.payload
    };
  };

  const saveActiveBalance = async (): Promise<SavedBalance> => {
    if (!tournamentId || formationNodeId === null) {
      throw new WordedError(t("errors.noTournament"));
    }

    return balancerAdminService.saveBalance(
      tournamentId,
      formationNodeId,
      buildActiveBalanceSaveInput()
    );
  };

  const applySavedBalanceVariant = (savedBalance: SavedBalance) => {
    const savedVariant = buildVariantFromSavedBalance(savedBalance);
    setVariants((current) => upsertSavedVariant(current, savedVariant));
    setActiveVariantId(savedVariant.id);
  };

  const runBalanceMutation = useMutation({
    mutationFn: async () => {
      if (!tournamentId || formationNodeId === null) throw new WordedError(t("errors.noTournament"));
      if (!excludeInvalidPlayers && invalidPlayerStates.length > 0) {
        throw new WordedError(t("errors.unresolvedIssues"));
      }
      // The pool the server balances is the tournament's own, resolved by the
      // roster engine. The client decides whether the run is allowed, which
      // config to send and, when skipping invalid players, which of the pool's
      // registrations to keep (the server only ever narrows its pool by them).
      const playersForBalance = excludeInvalidPlayers ? readyPlayers : poolPlayers;
      if (playersForBalance.length === 0) throw new WordedError(t("errors.noPlayers"));
      const sanitizedDraftConfig = sanitizeBalancerConfig(draftConfig);
      let config =
        Object.keys(sanitizedDraftConfig).length > 0
          ? sanitizedDraftConfig
          : (balancerConfigData?.presets[selectedPreset] ?? balancerConfigData?.defaults);
      if (config && isConfigDirty) {
        const savedConfig = await balancerAdminService.upsertTournamentConfig(tournamentId, formationNodeId, {
          config_json: sanitizeBalancerConfig(config) as Record<string, unknown>
        });
        config = savedConfig.config_json as BalancerConfig;
        onTournamentConfigSaved(config);
      }
      const skipped = excludeInvalidPlayers ? invalidPlayerStates.length : 0;
      return {
        job: await balancerService.createTournamentBalanceJob({
          tournament_id: tournamentId,
          formation_node_id: formationNodeId,
          config_overrides: (config as BalancerConfig | undefined) ?? null,
          registration_ids: excludeInvalidPlayers ? readyPlayers.map((player) => player.id) : undefined
        }),
        skipped,
        config: config as BalancerConfig | undefined
      };
    },
    onSuccess: ({ job, skipped, config }) => {
      // Immediate optimistic feedback; subsequent status (running/progress/
      // succeeded/failed) and the resulting variants arrive via the realtime
      // balancer topic, so the initiator and every other viewer stay in sync
      // through a single handler (see useBalancerRealtime).
      dispatchJob({
        type: "update",
        status: job.status,
        message: t("job.created"),
        progress: 0
      });
      onJobCreated(job.job_id, { skipped, config });
    },
    meta: { errorTitle: t("job.failed") }
  });

  const saveBalanceMutation = useMutation({
    mutationFn: async () => {
      return saveActiveBalance();
    },
    onSuccess: async (savedBalance) => {
      // Before the refetch: until then the variant counts as unsaved edits, which a read never replaces.
      applySavedBalanceVariant(savedBalance);
      await queryClient.invalidateQueries({
        queryKey: balancerQueryKeys.publicBalance(tournamentId, formationNodeId)
      });
      notify.success(t("toasts.balanceSaved"));
    },
    meta: { errorTitle: t("failed.saveBalance") }
  });

  const exportToTournamentMutation = useMutation({
    mutationFn: async ({
      onStageChange
    }: ExportToTournamentVariables = {}): Promise<ExportToTournamentResult> => {
      await runReportedStage("validate", onStageChange, async () => {
        buildActiveBalanceSaveInput();
      });

      const savedBalance = await runReportedStage("save", onStageChange, saveActiveBalance);
      // Right after the save, not after the export: refused, the balance is still saved.
      applySavedBalanceVariant(savedBalance);
      const exportResult = await runReportedStage("export", onStageChange, () =>
        balancerAdminService.exportBalance(savedBalance.id)
      );

      await runReportedStage("refresh", onStageChange, invalidateTournamentExportQueries);

      return { exportResult };
    },
    // The export dialog shows the failure (BalancerMainPageClient.runTournamentExport).
    meta: { suppressErrorToast: true },
    onError: () => void invalidateTournamentExportQueries(),
    onSuccess: ({ exportResult }) => {
      const showResult = exportResult.advisories.length ? notify.warning : notify.success;
      showResult(t("toasts.teamsExported"), {
        description: [
          t("toasts.teamsCreated", { count: exportResult.imported_teams }),
          ...exportResult.advisories
        ].join("\n")
      });
    }
  });

  // Rank-only correction: the teams already in the tournament keep their rosters
  // (and whatever bracket references them) — only the numbers are refreshed from
  // the saved balance. Save first if the editor holds newer ranks.
  const exportRanksMutation = useMutation({
    mutationFn: async (balanceId: number) => {
      const result = await balancerAdminService.exportBalanceRanks(balanceId);
      await invalidateTournamentExportQueries();
      return result;
    },
    onSuccess: (result) => {
      notify.success(t("toasts.ranksExported"), {
        description: t("toasts.ranksUpdated", { count: result.updated_players })
      });
    },
    meta: { errorTitle: t("toasts.ranksExportFailed") }
  });

  // Import loads the file as another variant — creating tournament teams stays an
  // explicit Save / Export to Tournament step, same as for a generated balance.
  const importBalanceMutation = useMutation({
    mutationFn: async ({ file, onStageChange }: ImportBalanceVariables) => {
      if (!tournamentId) throw new WordedError(t("errors.noTournament"));
      if (!slotCodes) throw new WordedError(t("errors.rolesLoading"));

      const payload = await runReportedStage("read", onStageChange, async () =>
        parseImportedBalancePayload(await file.text(), slotCodes, tImport)
      );

      return runReportedStage("load", onStageChange, async () => {
        const variant: BalanceVariant = {
          id: `imported-${Date.now()}`,
          label: `Imported ${file.name}`,
          labelSource: { kind: "imported", fileName: file.name },
          payload,
          source: "imported"
        };
        setVariants((current) => [...current, variant]);
        setActiveVariantId(variant.id);
        return { variant, teamCount: payload.teams.length };
      });
    },
    onSuccess: ({ teamCount }) => {
      notify.success(t("toasts.balanceImported"), {
        description: t("toasts.balanceImportedDescription", { count: teamCount })
      });
    },
    // The import dialog shows the failure.
    meta: { suppressErrorToast: true }
  });

  return {
    updatePlayerMutation,
    setPlayerPoolMembershipMutation,
    setBalancerStatusMutation,
    bulkPoolMembershipMutation,
    bulkBalancerStatusMutation,
    runBalanceMutation,
    saveBalanceMutation,
    exportToTournamentMutation,
    exportRanksMutation,
    importBalanceMutation
  };
}
