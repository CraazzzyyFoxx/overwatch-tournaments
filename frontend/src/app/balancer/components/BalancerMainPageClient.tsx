"use client";

import { useCallback, useEffect, useMemo, useRef, useState, type PointerEvent } from "react";
import dynamic from "next/dynamic";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { AlertTriangle, CheckCircle2, Info, Shuffle, Users } from "lucide-react";

import { BalancingPoolSidebar, type BalancingPoolSidebarHandle } from "@/app/balancer/components/BalancingPoolSidebar";
import { WorkspacePlayersSidebar } from "@/app/balancer/components/WorkspacePlayersSidebar";
import { PresetRunPanel } from "@/app/balancer/components/PresetRunPanel";
import { useBalancerTournamentId } from "@/app/balancer/components/useBalancerTournamentId";
import { FlowNodeSelect } from "@/components/kit/FlowNodeSelect";
import { FlowNodeControls } from "@/components/tournaments/FlowNodeControls";
import { UnlinkedRegistrationsNotice, countUnlinkedRegistrations } from "@/components/kit/UnlinkedRegistrationsNotice";
import { FLOW_NODE_PARAM, useFlowNodeParam } from "@/hooks/useFlowNodeParam";
import { useQueryParams } from "@/hooks/useQueryParams";
import { useBalancerJob } from "@/app/balancer/components/useBalancerJob";
import { useBalancerMutations } from "@/app/balancer/components/useBalancerMutations";
import { useDoublePress } from "@/app/balancer/components/useDoublePress";
import { balancerRealtimeTopic, useBalancerRealtime } from "@/app/balancer/components/useBalancerRealtime";
import { useTournamentDivisionGridVersion } from "@/hooks/useCurrentWorkspace";
import { usePermissions } from "@/hooks/usePermissions";
import { useAuthProfileStore } from "@/stores/auth-profile.store";
import { nodesOfKind, poolRegistrationNodeIds } from "@/lib/tournament/flow-nodes";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { useDraftPlayerCardPrefetch } from "@/hooks/useDraftData";
import { usePoolRegistrations } from "@/hooks/usePoolRegistrations";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import { localizedStatusMeta, mergeStatusOptions } from "@/lib/registration/balancer-statuses";
import { ratedDimension, slotCodeOrder } from "@/lib/roster/ontology";
import { slotCodesOf } from "@/lib/roster/shape";
import { tournamentOverviewQueryOptions } from "@/lib/tournament/overview-query";
import { notify } from "@craazzzyyfoxx/admin-kit/kit/notify";
import { useDescribeError } from "@craazzzyyfoxx/admin-kit/provider";
import { useFlowPath } from "@/hooks/useFlowPath";
import { ApiError } from "@/lib/api/error";
import { WordedError } from "@/lib/worded-error";
import { ConfirmDialog } from "@craazzzyyfoxx/admin-kit/kit/ConfirmDialog";
import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import type { FlowStep } from "@/lib/tournament/flow-path";
import balancerAdminService from "@/services/balancer-admin.service";
import balancerService from "@/services/balancer.service";
import { useWorkspaceStore } from "@/stores/workspace.store";
import type { BalancerPlayerExportFormat } from "@/types/balancer-admin.types";
import type { BalancerConfig } from "@/types/balancer.types";
import type { StatusScope } from "@/types/registration.types";
import type { DivisionGrid } from "@/types/workspace.types";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { ResizableHandle, ResizablePanel, ResizablePanelGroup } from "@/components/ui/resizable";

import { BalancerActionsPanel } from "./BalancerActionsPanel";
import { BalancerEditorPanel } from "./BalancerEditorPanel";
import { BalancerPresenceStack } from "./BalancerPresenceStack";
import { TeamDistributionPanel } from "./TeamDistributionPanel";
import { VariantSelector } from "./VariantSelector";
import {
  createOperationSteps,
  updateOperationStepStatus,
  type BalancerOperationStep,
  type BalancerOperationStepStatus
} from "./operation-steps";
import {
  CUSTOM_PRESET,
  EMPTY_SETTINGS,
  areBalancerConfigsEqual,
  findMatchingPreset,
  receiveSavedConfig,
  resolveInitialBalancerConfig,
  sanitizeBalancerConfig
} from "./balancer-config-helpers";
import {
  getCanRunBalance,
  getPresetOptions,
  replaceVariantPayload,
  isEditOfOlderSave,
  receiveSavedVariant,
  buildBalancerPageCollections,
  poolMismatch
} from "./balancer-page-selectors";
import {
  buildTeamNamesText,
  buildVariantFromSavedBalance,
  createSyntheticPlayerFromRegistration,
  downloadPlayersExport,
  getPlayerValidationIssues,
  type BalanceVariant
} from "@/components/balancer/workspace-helpers";
import { balancerQueryKeys } from "@/lib/balancer/query-keys";
import {
  EXPORT_TO_TOURNAMENT_STEPS,
  IMPORT_JSON_STEPS,
  RAIL_WIDTH_PX,
  SIDEBAR_MIN_PX,
  TEAMS_MIN_PX,
  useIsWideBalancerLayout,
  usePersistedPoolWidth,
  useRightPanel
} from "./useBalancerLayout";

/** Until the tournament's grid resolves: crests render their neutral missing state, never another grid's. */
const EMPTY_GRID: DivisionGrid = { tiers: [] };

/** Enough names to recognise a pool by. The count stands before them, and forty names would take the teams' room. */
const NAMES_LISTED = 5;
const listNames = (names: readonly string[]) =>
  names.slice(0, NAMES_LISTED).join(", ") + (names.length > NAMES_LISTED ? "…" : "");

// Dialogs, sheets and the player's card render nothing until opened: lazy chunks, so they
// (and the image rasteriser behind the export dialog) are not first-load JS.
const BalancerPlayerInspector = dynamic(
  () => import("./BalancerPlayerInspector").then((m) => m.BalancerPlayerInspector),
  { ssr: false }
);
const PlayerEditModal = dynamic(
  () => import("@/app/balancer/components/PlayerEditSheet").then((m) => m.PlayerEditModal),
  { ssr: false }
);
const BalancerConfigDrawer = dynamic(
  () => import("@/app/balancer/components/BalancerConfigDrawer").then((m) => m.BalancerConfigDrawer),
  { ssr: false }
);
const BalanceImageExportDialog = dynamic(
  () => import("./BalanceImageExportDialog").then((m) => m.BalanceImageExportDialog),
  { ssr: false }
);
const BalancerOperationDialog = dynamic(
  () => import("./BalancerOperationDialog").then((m) => m.BalancerOperationDialog),
  { ssr: false }
);

export function BalancerMainPageClient() {
  const t = useTranslations("balancerTool.page");
  const tournamentId = useBalancerTournamentId();
  const workspaceId = useWorkspaceStore((state) => state.entityWorkspaceId ?? state.currentWorkspaceId);
  const { canAccessPermission } = usePermissions();
  const describeError = useDescribeError();
  const flowPath = useFlowPath(tournamentId);
  const tPath = useTranslations("common.flowPath");
  const tRegistrations = useTranslations("registrationsAdmin");
  const currentUserId = useAuthProfileStore((state) => state.user?.id ?? null);
  const queryClient = useQueryClient();
  const sidebarRef = useRef<BalancingPoolSidebarHandle>(null);
  const isWideLayout = useIsWideBalancerLayout();

  const [jobState, dispatchJob] = useBalancerJob();
  const [variants, setVariants] = useState<BalanceVariant[]>([]);
  const [activeVariantId, setActiveVariantId] = useState<string | null>(null);
  const [presenceUserIds, setPresenceUserIds] = useState<number[]>([]);
  /** Whose card is open beside the teams, and whose roles and ranks are being edited in the sheet over them. */
  const [selectedPlayerId, setSelectedPlayerId] = useState<number | null>(null);
  const [editingPlayerId, setEditingPlayerId] = useState<number | null>(null);
  const [excludeInvalidPlayers, setExcludeInvalidPlayers] = useState(false);
  const [isPoolSidebarCollapsed, setIsPoolSidebarCollapsed] = useState(false);
  const [isPlayersSidebarCollapsed, setIsPlayersSidebarCollapsed] = useState(true);
  const [isConfigDrawerOpen, setIsConfigDrawerOpen] = useState(false);
  const [isImageExportOpen, setIsImageExportOpen] = useState(false);
  const [isTournamentExportOpen, setIsTournamentExportOpen] = useState(false);
  const [tournamentExportSteps, setTournamentExportSteps] = useState<BalancerOperationStep[]>(() =>
    createOperationSteps(EXPORT_TO_TOURNAMENT_STEPS)
  );
  const [tournamentExportSummary, setTournamentExportSummary] = useState<string | null>(null);
  const [tournamentExportError, setTournamentExportError] = useState<string | null>(null);
  // The flow moves an export needs first, awaiting the organizer's go-ahead.
  const [exportPrerequisites, setExportPrerequisites] = useState<FlowStep[] | null>(null);
  const [isPreparingExport, setIsPreparingExport] = useState(false);
  const [isJsonImportOpen, setIsJsonImportOpen] = useState(false);
  const [jsonImportSteps, setJsonImportSteps] = useState<BalancerOperationStep[]>(() =>
    createOperationSteps(IMPORT_JSON_STEPS)
  );
  const [jsonImportSummary, setJsonImportSummary] = useState<string | null>(null);
  const [jsonImportError, setJsonImportError] = useState<string | null>(null);
  const [lastJsonImportFile, setLastJsonImportFile] = useState<File | null>(null);
  const [settings, setSettings] = useState(EMPTY_SETTINGS);
  const { draft: draftConfig, saved: savedTournamentConfig, preset: selectedPreset } = settings;
  // Owner metadata supplies both roster shape and the player editor's grid pin.
  // Reuse the public shell's query and embedded version rather than refetching it.
  const tournamentQuery = useQuery({
    ...tournamentOverviewQueryOptions(tournamentId as number),
    enabled: tournamentId !== null
  });
  const { panelRef: poolPanelRef, saveWidth: savePoolWidth } = usePersistedPoolWidth(isWideLayout);
  // The balance, its config and every export belong to one formation node of the tournament.
  const formationNodeId = useFlowNodeParam(tournamentQuery.data, "formation", "balancer");
  const formationNode = nodesOfKind(tournamentQuery.data, "formation").find((node) => node.id === formationNodeId);
  // The pool is what the formation takes as input: the entries of every upstream registration node (Decision 9).
  const registrationNodeIds = poolRegistrationNodeIds(formationNode);
  const { setParams } = useQueryParams();

  const registrationsQuery = usePoolRegistrations({
    tournamentId,
    nodeIds: registrationNodeIds,
    includeDeleted: false,
    queryKey: (nodeId) => balancerQueryKeys.registrations(tournamentId, nodeId)
  });

  const savedBalanceQuery = useQuery({
    queryKey: balancerQueryKeys.publicBalance(tournamentId, formationNodeId),
    queryFn: () => balancerAdminService.getBalance(tournamentId as number, formationNodeId as number),
    enabled: tournamentId !== null && formationNodeId !== null,
    refetchOnWindowFocus: false
  });

  const tournamentConfigQuery = useQuery({
    queryKey: balancerQueryKeys.tournamentConfig(tournamentId, formationNodeId),
    queryFn: () => balancerAdminService.getTournamentConfig(tournamentId as number, formationNodeId as number),
    enabled: tournamentId !== null && formationNodeId !== null,
    refetchOnWindowFocus: false
  });

  // The one grid every rank on this page resolves through — pool, editor, export and the player sheet alike.
  const divisionGridVersion = useTournamentDivisionGridVersion(
    tournamentQuery.data?.discipline,
    tournamentQuery.data?.division_grid_version_id,
    tournamentQuery.data?.division_grid_version
  );
  const divisionGrid: DivisionGrid = divisionGridVersion ?? EMPTY_GRID;
  // The solver config of the tournament's game: its defaults and presets carry that game's role weights.
  const configDiscipline = tournamentQuery.data?.discipline ?? null;
  const balancerConfigQuery = useQuery({
    queryKey: balancerQueryKeys.publicConfig(configDiscipline),
    queryFn: ({ signal }) => balancerService.getConfig(configDiscipline as string, signal),
    enabled: configDiscipline !== null,
    staleTime: Number.POSITIVE_INFINITY
  });
  const ontology =
    useDisciplineMetadata(tournamentQuery.data?.workspace_id ?? "all", tournamentQuery.data?.discipline ?? null).data ??
    null;
  const slotLabel = useSlotLabel(ontology);
  // Whose handle answers name a player; `null` while the game's metadata loads or for a game with no identity.
  const identityProvider = ontology?.discipline.identity_provider ?? null;
  // The buckets a balance file may carry: the owner game's role codes and the open slot. `null` while they load.
  const slotCodes = ontology ? slotCodeOrder(ontology) : null;
  const roleCodes = tournamentQuery.data?.roster_shape ? slotCodesOf(tournamentQuery.data.roster_shape.slots) : null;

  const customStatusesQuery = useQuery({
    queryKey: balancerQueryKeys.statusCatalog(workspaceId),
    queryFn: () => balancerAdminService.listStatusCatalog(workspaceId as number),
    enabled: workspaceId !== null
  });

  const workspaceBalancerConfigQuery = useQuery({
    queryKey: balancerQueryKeys.workspaceConfig(workspaceId),
    queryFn: () => balancerAdminService.getWorkspaceBalancerConfig(workspaceId as number),
    enabled: workspaceId !== null
  });

  /* eslint-disable react-hooks/set-state-in-effect -- Local balancer state intentionally resets when the selected tournament or saved balance changes. */
  useEffect(() => {
    setVariants([]);
    setActiveVariantId(null);
    setSelectedPlayerId(null);
    dispatchJob({ type: "clear" });
    setEditingPlayerId(null);
    setExcludeInvalidPlayers(false);
    setIsPoolSidebarCollapsed(false);
    poolPanelRef.current?.expand();
    setIsConfigDrawerOpen(false);
    setIsImageExportOpen(false);
    setIsTournamentExportOpen(false);
    setIsJsonImportOpen(false);
    setTournamentExportSteps(createOperationSteps(EXPORT_TO_TOURNAMENT_STEPS));
    setJsonImportSteps(createOperationSteps(IMPORT_JSON_STEPS));
    setTournamentExportSummary(null);
    setTournamentExportError(null);
    setJsonImportSummary(null);
    setJsonImportError(null);
    setLastJsonImportFile(null);
    setSettings(EMPTY_SETTINGS);
  }, [tournamentId, formationNodeId, poolPanelRef]);

  useEffect(() => {
    if (!balancerConfigQuery.data) {
      return;
    }

    const nextConfig = resolveInitialBalancerConfig(balancerConfigQuery.data, tournamentConfigQuery.data?.config_json);
    const nextPreset =
      findMatchingPreset(nextConfig, balancerConfigQuery.data.presets, balancerConfigQuery.data.defaults) ??
      (tournamentConfigQuery.data ? CUSTOM_PRESET : "DEFAULT");
    setSettings((current) => receiveSavedConfig(current, nextConfig, nextPreset));
  }, [balancerConfigQuery.data, tournamentConfigQuery.data]);

  useEffect(() => {
    if (!savedBalanceQuery.data) {
      return;
    }

    const savedVariant = buildVariantFromSavedBalance(savedBalanceQuery.data);
    setVariants((current) => receiveSavedVariant(current, savedVariant));
    setActiveVariantId((current) => current ?? savedVariant.id);
  }, [savedBalanceQuery.data]);
  /* eslint-enable react-hooks/set-state-in-effect */

  // Not a part of the pool while a node has yet to answer: a balance would be run from that part.
  const poolRegistrations = registrationsQuery.isComplete ? registrationsQuery.data : undefined;
  // The registration nodes to read are known only with the tournament: the pool waits for both, and fails with either.
  const isPoolLoading = tournamentQuery.isLoading || registrationsQuery.isLoading;
  const failedPoolRead =
    tournamentQuery.isError && !tournamentQuery.data
      ? tournamentQuery
      : registrationsQuery.isError && !poolRegistrations
        ? registrationsQuery
        : undefined;
  const failedRead =
    failedPoolRead ?? (savedBalanceQuery.isError && !savedBalanceQuery.data ? savedBalanceQuery : undefined);
  const registrations = poolRegistrations ?? [];
  const {
    registrationsById,
    applications,
    applicationsById,
    allPlayerValidationStates,
    readyPlayers,
    poolPlayers,
    invalidPlayerStates,
    flexPoolCount
  } = useMemo(
    () => buildBalancerPageCollections(registrations, divisionGrid, slotLabel, identityProvider),
    [divisionGrid, registrations, slotLabel, identityProvider]
  );

  const workspaceBalancerConfig = workspaceBalancerConfigQuery.data ?? null;
  const enrichedPlayerValidationStates = useMemo(
    () =>
      allPlayerValidationStates.map((state) => ({
        player: state.player,
        issues: getPlayerValidationIssues(
          state.player,
          applicationsById.get(state.player.application_id) ?? null,
          workspaceBalancerConfig,
          divisionGrid,
          slotLabel
        )
      })),
    [allPlayerValidationStates, applicationsById, workspaceBalancerConfig, divisionGrid, slotLabel]
  );

  const activeVariant = useMemo(
    () => variants.find((variant) => variant.id === activeVariantId) ?? null,
    [activeVariantId, variants]
  );
  // Only once the pool has loaded: an empty pool would put every placed player "outside" it.
  const activeMismatch = useMemo(
    () => (activeVariant && poolRegistrations ? poolMismatch(activeVariant.payload, readyPlayers, poolPlayers) : null),
    [activeVariant, poolRegistrations, readyPlayers, poolPlayers]
  );
  // The persisted balance is only "current" while the active variant is the saved
  // one and nobody has edited it since. Any editor change or a regenerated variant
  // is new work, so Save/Export become available again.
  const isBalanceSaved = activeVariant?.source === "saved" && !activeVariant.dirty;
  const isBalanceExported = isBalanceSaved && savedBalanceQuery.data?.exported_at != null;
  const inspectedRegistration = selectedPlayerId !== null ? registrationsById.get(selectedPlayerId) : undefined;
  const inspectedState = enrichedPlayerValidationStates.find(({ player }) => player.id === selectedPlayerId);
  const isCardOpen = inspectedRegistration !== undefined && inspectedState !== undefined && configDiscipline !== null;
  const {
    panelRef: playersPanelRef,
    saveWidth: savePlayersWidth,
    toggleList: togglePlayersList,
    askForList
  } = useRightPanel(isWideLayout, isCardOpen);
  const poolUserIds = useMemo(
    () => (poolRegistrations ?? []).flatMap((registration) => registration.user_id ?? []),
    [poolRegistrations]
  );
  const quickEditRegistration = useMemo(
    () => (editingPlayerId !== null ? (registrationsById.get(editingPlayerId) ?? null) : null),
    [editingPlayerId, registrationsById]
  );
  // Edited on the registration's real per-role ranks, never the `allRoles`-flattened
  // view `players` carries for the pool table/validation/solver (see
  // `buildBalancerPageCollections`) — that max-rank flattening is a read-only
  // computation aid for flex tournaments, not ground truth to save back over
  // the player's actual ranks.
  const quickEditPlayer = useMemo(
    () =>
      quickEditRegistration
        ? createSyntheticPlayerFromRegistration(quickEditRegistration, divisionGrid, identityProvider)
        : null,
    [quickEditRegistration, divisionGrid, identityProvider]
  );
  const playerStatusOptions = useMemo(() => {
    const optionsOf = (scope: StatusScope) => {
      const { system, custom } = mergeStatusOptions(scope, customStatusesQuery.data);
      return { system: system.map((status) => localizedStatusMeta(status, tRegistrations)), custom };
    };
    return { registration: optionsOf("registration"), balancer: optionsOf("balancer") };
  }, [customStatusesQuery.data, tRegistrations]);
  const presetOptions = useMemo(
    () => getPresetOptions(balancerConfigQuery.data?.presets),
    [balancerConfigQuery.data?.presets]
  );
  const visiblePresetOptions = useMemo(
    () =>
      selectedPreset === CUSTOM_PRESET && !presetOptions.includes(CUSTOM_PRESET)
        ? [...presetOptions, CUSTOM_PRESET]
        : presetOptions,
    [presetOptions, selectedPreset]
  );
  const isConfigDirty = useMemo(
    () => !areBalancerConfigsEqual(draftConfig, savedTournamentConfig),
    [draftConfig, savedTournamentConfig]
  );
  // Presets the catalog names read translated; a server preset it does not know reads as its key.
  const presetKey = `presets.${selectedPreset}` as "presets.DEFAULT";
  const selectedPresetLabel = t.has(presetKey)
    ? t(presetKey)
    : balancerConfigQuery.data?.presets[selectedPreset]
      ? selectedPreset
      : t("presets.CUSTOM");
  const saveConfigMutation = useMutation({
    mutationFn: async () => {
      if (!tournamentId || formationNodeId === null) throw new WordedError(t("errors.noTournament"));
      const saved = await balancerAdminService.upsertTournamentConfig(tournamentId, formationNodeId, {
        config_json: sanitizeBalancerConfig(draftConfig) as Record<string, unknown>
      });
      return saved.config_json as BalancerConfig;
    },
    onSuccess: async (config) => {
      setSettings((current) => ({ ...current, draft: config, saved: config }));
      await queryClient.invalidateQueries({
        queryKey: balancerQueryKeys.tournamentConfig(tournamentId, formationNodeId)
      });
      notify.success(t("toasts.settingsSaved"));
    },
    meta: { errorTitle: t("failed.settings") }
  });

  const exportPlayersMutation = useMutation({
    mutationFn: async ({ format, includePrivate }: { format: BalancerPlayerExportFormat; includePrivate: boolean }) => {
      const selectedTournamentId = tournamentId;
      if (!selectedTournamentId || registrationNodeIds.length === 0) throw new WordedError(t("errors.noTournament"));
      // One export per feeding node, merged oldest first so the newest node's row wins per player.
      const payloads = await Promise.all(
        registrationNodeIds.map((nodeId) =>
          balancerAdminService.exportPlayers(selectedTournamentId, nodeId, format, includePrivate)
        )
      );
      const payload = {
        ...payloads[0]!,
        players: Object.assign({}, ...[...payloads].reverse().map((exported) => exported.players))
      };
      return { payload, tournamentId: selectedTournamentId };
    },
    onSuccess: ({ payload, tournamentId: exportedTournamentId }) => {
      const playerCount = Object.keys(payload.players).length;
      downloadPlayersExport(payload, exportedTournamentId);
      notify.success(t("toasts.playersExported"), {
        description: t("toasts.playersExportedDescription", { count: playerCount, format: payload.format })
      });
    },
    meta: { errorTitle: t("failed.exportPlayers") }
  });

  const handleSelectPreset = useCallback(
    (preset: string) => {
      if (preset === CUSTOM_PRESET) {
        setSettings((current) => ({ ...current, preset: CUSTOM_PRESET }));
        return;
      }

      const config = balancerConfigQuery.data?.presets[preset] ?? balancerConfigQuery.data?.defaults;
      if (!config) {
        return;
      }

      setSettings((current) => ({ ...current, draft: sanitizeBalancerConfig(config), preset }));
    },
    [balancerConfigQuery.data]
  );

  const handleConfigChange = (patch: BalancerConfig) => {
    const nextConfig = sanitizeBalancerConfig({ ...draftConfig, ...patch });
    const preset =
      findMatchingPreset(nextConfig, balancerConfigQuery.data?.presets ?? {}, balancerConfigQuery.data?.defaults) ??
      CUSTOM_PRESET;
    setSettings((current) => ({ ...current, draft: nextConfig, preset }));
  };

  const openSettings = () => {
    setSettings((current) => ({ ...current, beforeEdit: { config: current.draft, preset: current.preset } }));
    setIsConfigDrawerOpen(true);
  };

  const cancelSettings = () => {
    setSettings((current) =>
      current.beforeEdit
        ? { ...current, draft: current.beforeEdit.config, preset: current.beforeEdit.preset }
        : current
    );
    setIsConfigDrawerOpen(false);
  };

  const handleConfigSavedFromRun = useCallback(
    (config: BalancerConfig) => {
      const sanitized = sanitizeBalancerConfig(config);
      setSettings((current) => ({ ...current, draft: sanitized, saved: sanitized }));
      void queryClient.invalidateQueries({
        queryKey: balancerQueryKeys.tournamentConfig(tournamentId, formationNodeId)
      });
    },
    [queryClient, tournamentId, formationNodeId]
  );

  const handleResetConfig = useCallback(() => {
    const nextConfig = balancerConfigQuery.data?.defaults ?? {};
    setSettings((current) => ({ ...current, draft: sanitizeBalancerConfig(nextConfig), preset: "DEFAULT" }));
  }, [balancerConfigQuery.data?.defaults]);

  const { registerLocalJob } = useBalancerRealtime({
    tournamentId,
    formationNodeId,
    dispatchJob,
    setVariants,
    setActiveVariantId,
    setPresence: setPresenceUserIds
  });

  const {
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
  } = useBalancerMutations({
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
    balancerConfigData: balancerConfigQuery.data,
    draftConfig,
    isConfigDirty,
    onTournamentConfigSaved: handleConfigSavedFromRun,
    activeVariant,
    onJobCreated: registerLocalJob,
    slotCodes,
    ratedDimension: ontology ? (ratedDimension(ontology)?.code ?? null) : null
  });

  const canRunBalance = useMemo(
    () =>
      getCanRunBalance({
        isRunPending: runBalanceMutation.isPending,
        poolPlayerCount: poolPlayers.length,
        invalidPlayerCount: invalidPlayerStates.length,
        readyPlayerCount: readyPlayers.length,
        excludeInvalidPlayers
      }),
    [
      excludeInvalidPlayers,
      invalidPlayerStates.length,
      poolPlayers.length,
      readyPlayers.length,
      runBalanceMutation.isPending
    ]
  );
  const handleFocusNeedsFixView = useCallback(() => {
    poolPanelRef.current?.expand();
    sidebarRef.current?.focusNeedsFixView();
  }, [poolPanelRef]);

  const handleFocusExcludedView = useCallback(() => {
    poolPanelRef.current?.expand();
    sidebarRef.current?.focusExcludedView();
  }, [poolPanelRef]);

  const handleTogglePoolCollapsed = useCallback(() => {
    const panel = poolPanelRef.current;
    if (panel?.isCollapsed()) panel.expand();
    else panel?.collapse();
  }, [poolPanelRef]);

  const { notePress, onClickCapture } = useDoublePress(setEditingPlayerId);
  const handleSelectPlayer = useCallback(
    (playerId: number | null) => {
      notePress(playerId);
      setSelectedPlayerId(playerId);
    },
    [notePress]
  );

  const handleCloseInspector = useCallback(() => setSelectedPlayerId(null), []);
  const handleBackToList = useCallback(() => {
    askForList();
    setSelectedPlayerId(null);
  }, [askForList]);

  // The stats of the player the pointer rests on, in the pool or in a team, are read ahead: the card opens with them.
  const prefetchPlayerCard = useDraftPlayerCardPrefetch(configDiscipline ?? "");
  const handlePlayerHover = (event: PointerEvent<HTMLDivElement>) => {
    const row = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-player-id]") : null;
    prefetchPlayerCard(row ? (registrationsById.get(Number(row.dataset.playerId))?.user_id ?? null) : null);
  };

  const handleSetPoolMembership = useCallback(
    (playerId: number, isInPool: boolean) => setPlayerPoolMembershipMutation.mutateAsync({ playerId, isInPool }),
    [setPlayerPoolMembershipMutation]
  );

  const handleSetBalancerStatus = useCallback(
    (playerId: number, balancerStatus: string) => setBalancerStatusMutation.mutateAsync({ playerId, balancerStatus }),
    [setBalancerStatusMutation]
  );

  const handleBulkPoolMembership = useCallback(
    (playerIds: number[], isInPool: boolean) => bulkPoolMembershipMutation.mutateAsync({ playerIds, isInPool }),
    [bulkPoolMembershipMutation]
  );

  const handleBulkBalancerStatus = useCallback(
    (playerIds: number[], balancerStatus: string) =>
      bulkBalancerStatusMutation.mutateAsync({ playerIds, balancerStatus }),
    [bulkBalancerStatusMutation]
  );

  const handleBalancePayloadChange = useCallback(
    (payload: Parameters<typeof replaceVariantPayload>[2]) => {
      if (!activeVariantId) {
        return;
      }

      setVariants((current) => replaceVariantPayload(current, activeVariantId, payload));
    },
    [activeVariantId]
  );

  const handleScreenshot = useCallback(() => {
    setIsImageExportOpen(true);
  }, []);

  const handleCopyNames = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(buildTeamNamesText(activeVariant?.payload ?? null));
      notify.success(t("toasts.namesCopied"));
    } catch {
      notify.error(t("toasts.namesCopyFailed"));
    }
  }, [activeVariant, t]);

  const handleTournamentExportStageChange = useCallback((stepId: string, status: BalancerOperationStepStatus) => {
    setTournamentExportSteps((current) => updateOperationStepStatus(current, stepId, status));
  }, []);

  const handleJsonImportStageChange = useCallback((stepId: string, status: BalancerOperationStepStatus) => {
    setJsonImportSteps((current) => updateOperationStepStatus(current, stepId, status));
  }, []);

  const runTournamentExport = useCallback(() => {
    setTournamentExportSteps(createOperationSteps(EXPORT_TO_TOURNAMENT_STEPS));
    setTournamentExportSummary(null);
    setTournamentExportError(null);
    setIsTournamentExportOpen(true);
    exportToTournamentMutation.mutate(
      { onStageChange: handleTournamentExportStageChange },
      {
        onSuccess: ({ exportResult }) => {
          setTournamentExportSummary(
            t("operation.exportSummary", {
              imported: exportResult.imported_teams,
              removed: exportResult.removed_teams
            })
          );
        },
        onError: (error) => {
          // A refusal names one blocked step; the plan names all of them, in the order the server takes them.
          const steps =
            formationNodeId !== null && error instanceof ApiError && error.status === 409
              ? flowPath.describeSteps(flowPath.plan(formationNodeId, "forming"))
              : null;
          setTournamentExportError([describeError(error).message, steps].filter(Boolean).join("\n\n"));
        }
      }
    );
  }, [exportToTournamentMutation, handleTournamentExportStageChange, describeError, flowPath, formationNodeId, t]);

  // Export writes teams only while the formation is forming: the moves that get it there are confirmed, run, then exported.
  const startTournamentExport = useCallback(() => {
    const steps = formationNodeId !== null ? flowPath.plan(formationNodeId, "forming") : [];
    if (steps.length > 0) setExportPrerequisites(steps);
    else runTournamentExport();
  }, [flowPath, formationNodeId, runTournamentExport]);

  const confirmExportPrerequisites = async (steps: FlowStep[]) => {
    setIsPreparingExport(true);
    try {
      await flowPath.run(steps);
      setExportPrerequisites(null);
      runTournamentExport();
    } catch (error) {
      notify.apiError(error, { title: t("errors.exportFailed") });
    } finally {
      setIsPreparingExport(false);
    }
  };

  const savedBalanceId = savedBalanceQuery.data?.id ?? null;
  const startRanksExport = useCallback(() => {
    if (savedBalanceId === null) return;
    exportRanksMutation.mutate(savedBalanceId);
  }, [exportRanksMutation, savedBalanceId]);

  const startJsonImport = useCallback(
    (file: File) => {
      setLastJsonImportFile(file);
      setJsonImportSteps(createOperationSteps(IMPORT_JSON_STEPS));
      setJsonImportSummary(null);
      setJsonImportError(null);
      setIsJsonImportOpen(true);
      importBalanceMutation.mutate(
        { file, onStageChange: handleJsonImportStageChange },
        {
          onSuccess: (result) => {
            setJsonImportSummary(t("operation.importSummary", { count: result.teamCount, file: file.name }));
          },
          onError: (error) => {
            setJsonImportError(describeError(error).message);
          }
        }
      );
    },
    [describeError, handleJsonImportStageChange, importBalanceMutation, t]
  );

  const quickPoolActionsPending =
    setPlayerPoolMembershipMutation.isPending ||
    setBalancerStatusMutation.isPending ||
    bulkPoolMembershipMutation.isPending ||
    bulkBalancerStatusMutation.isPending;

  const handleDeleteVariant = useCallback((id: string) => {
    setVariants((current) => {
      const next = current.filter((v) => v.id !== id);
      setActiveVariantId((currentActive) => {
        if (currentActive !== id) return currentActive;
        return next[0]?.id ?? null;
      });
      return next;
    });
  }, []);

  if (!tournamentId) {
    return (
      <Alert>
        <AlertTitle>{t("selectTournament.title")}</AlertTitle>
        <AlertDescription>{t("selectTournament.description")}</AlertDescription>
      </Alert>
    );
  }

  const poolElement = (
    <BalancingPoolSidebar
      ref={sidebarRef}
      key={tournamentId}
      collapsed={isWideLayout && isPoolSidebarCollapsed}
      // Stacked (below `lg`) the panel is a full-width row, where a rail would be a
      // viewport-wide strip of vertical text — so it only folds beside the teams.
      onToggleCollapsed={isWideLayout ? handleTogglePoolCollapsed : undefined}
      isLoading={isPoolLoading}
      isFailed={failedPoolRead !== undefined}
      allPlayerValidationStates={enrichedPlayerValidationStates}
      ontology={ontology}
      divisionGrid={divisionGrid}
      applications={applications}
      registrationsById={registrationsById}
      balancerStatusOptions={playerStatusOptions.balancer}
      selectedPlayerId={selectedPlayerId}
      onSelectPlayer={handleSelectPlayer}
      onEditPlayer={setEditingPlayerId}
      onSetPoolMembership={handleSetPoolMembership}
      onSetBalancerStatus={handleSetBalancerStatus}
      onBulkPoolMembership={handleBulkPoolMembership}
      onBulkBalancerStatus={handleBulkBalancerStatus}
      actionsDisabled={quickPoolActionsPending}
      workspaceId={workspaceId ?? undefined}
      workspaceBalancerConfig={workspaceBalancerConfig}
    />
  );

  const playersElement =
    workspaceId != null && tournamentQuery.data ? (
      <WorkspacePlayersSidebar
        key={workspaceId}
        workspaceId={workspaceId}
        discipline={tournamentQuery.data.discipline}
        canEdit={canAccessPermission("team.update", workspaceId)}
        collapsed={isWideLayout && isPlayersSidebarCollapsed}
        onToggleCollapsed={isWideLayout ? togglePlayersList : undefined}
      />
    ) : null;

  const cardElement =
    inspectedRegistration && inspectedState && configDiscipline !== null ? (
      <BalancerPlayerInspector
        registration={inspectedRegistration}
        state={inspectedState}
        payload={activeVariant?.payload ?? null}
        poolUserIds={poolUserIds}
        discipline={configDiscipline}
        ontology={ontology}
        divisionGrid={divisionGrid}
        statusOptions={playerStatusOptions.balancer}
        actionsDisabled={quickPoolActionsPending}
        onClose={handleCloseInspector}
        onBackToList={isWideLayout && playersElement ? handleBackToList : undefined}
        onEdit={setEditingPlayerId}
        onSetPoolMembership={handleSetPoolMembership}
        onSetBalancerStatus={handleSetBalancerStatus}
      />
    ) : null;

  const notices = (
    <>
      {/* Over the teams, or in their place while there are none (`BalancerEditorPanel`): the pool's own panel may be
          folded or behind the players' list. */}
      {failedPoolRead ? (
        <LoadErrorNote
          title={t("errors.poolLoadFailed")}
          error={failedPoolRead.error}
          onRetry={() => void failedPoolRead.refetch()}
        />
      ) : null}
      <UnlinkedRegistrationsNotice count={countUnlinkedRegistrations(registrations)} />
      {isEditOfOlderSave(activeVariant, savedBalanceQuery.data) ? (
        <Alert tone="warning">
          <AlertTriangle aria-hidden />
          <AlertTitle>{t("newerSave.title")}</AlertTitle>
          <AlertDescription>{t("newerSave.description")}</AlertDescription>
        </Alert>
      ) : null}
      {activeMismatch ? (
        <Alert tone="warning">
          <AlertTriangle aria-hidden />
          <AlertTitle>{t("poolMismatch.title")}</AlertTitle>
          <AlertDescription className="space-y-1">
            {activeMismatch.missing.length > 0 ? (
              <p>
                {t("poolMismatch.missing", {
                  count: activeMismatch.missing.length,
                  names: listNames(activeMismatch.missing.map((player) => player.identity))
                })}
              </p>
            ) : null}
            {activeMismatch.outside.length > 0 ? (
              <p>
                {t("poolMismatch.outside", {
                  count: activeMismatch.outside.length,
                  names: listNames(activeMismatch.outside)
                })}
              </p>
            ) : null}
            <p>{t("poolMismatch.hint")}</p>
          </AlertDescription>
        </Alert>
      ) : null}
    </>
  );

  const balancerContentElement = (
    // `min-w-0`: same grid-item rule the two sidebars already carry. Without it this
    // column keeps its min-content width and the panel's own `overflow: hidden`
    // clips the right-hand cards and the actions the moment the pool is widened.
    <div className="flex min-h-0 min-w-0 flex-col gap-3">
      {/* All of it scrolls, not the teams alone: under everything above them a laptop left them 320px. */}
      <div className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto pr-1 *:shrink-0">
        <div className="flex flex-wrap items-center gap-2 empty:hidden">
          <FlowNodeSelect
            tournament={tournamentQuery.data}
            kind="formation"
            value={formationNodeId}
            onChange={(nodeId) => setParams({ [FLOW_NODE_PARAM]: nodeId })}
          />
        </div>
        {/* Completing a forming formation waits for its teams: until the export, say so. */}
        {formationNode?.status === "forming" && savedBalanceQuery.data?.exported_at == null ? (
          <p className="flex items-center gap-2 rounded-xl border border-[color:var(--aqt-border)] p-3 text-caption">
            <Info aria-hidden className="size-4 shrink-0 text-[color:var(--aqt-fg-dim)]" />
            {tPath("balancerExportHint")}
          </p>
        ) : null}
        <PresetRunPanel
          tournamentId={tournamentId}
          phase={
            formationNode && tournamentQuery.data ? (
              <FlowNodeControls
                compact
                tournament={tournamentQuery.data}
                node={formationNode}
                canUpdate={canAccessPermission("tournament.update", workspaceId)}
              />
            ) : null
          }
          // Unread, the pool has no counts: zeros would claim there is nobody in it.
          counters={
            isPoolLoading || failedPoolRead
              ? []
              : [
                  { label: t("counters.pool"), value: poolPlayers.length, icon: Users },
                  { label: t("counters.ready"), value: readyPlayers.length, icon: CheckCircle2 },
                  { label: t("counters.needFix"), value: invalidPlayerStates.length, icon: AlertTriangle },
                  { label: t("counters.flex"), value: flexPoolCount, icon: Shuffle }
                ]
          }
          presetOptions={visiblePresetOptions}
          selectedPreset={selectedPreset}
          onSelectPreset={handleSelectPreset}
          invalidPlayerCount={invalidPlayerStates.length}
          excludeInvalidPlayers={excludeInvalidPlayers}
          onExcludeInvalidPlayersChange={setExcludeInvalidPlayers}
          onOpenSettings={openSettings}
          settingsDirty={isConfigDirty}
          canRunBalance={canRunBalance}
          onRunBalance={() => runBalanceMutation.mutate()}
          isRunPending={runBalanceMutation.isPending}
          onImportBalance={startJsonImport}
          isImportPending={importBalanceMutation.isPending}
          onExportPlayers={(format, includePrivate) => exportPlayersMutation.mutate({ format, includePrivate })}
          isExportPlayersPending={exportPlayersMutation.isPending}
          jobStatus={jobState.status}
          jobMessage={jobState.message}
          jobProgress={jobState.progress}
        />

        {activeVariant ? (
          <TeamDistributionPanel
            variant={activeVariant}
            variantSelector={
              variants.length > 1 ? (
                <VariantSelector
                  variants={variants}
                  activeVariantId={activeVariantId}
                  onSelectVariant={setActiveVariantId}
                  onDeleteVariant={handleDeleteVariant}
                />
              ) : undefined
            }
          />
        ) : null}
        {/* With no teams on screen a failed read is told in their place. */}
        {activeVariant || !failedRead ? notices : null}

        <BalancerEditorPanel
          activeVariant={activeVariant}
          isLoading={isPoolLoading || savedBalanceQuery.isLoading}
          onRetry={failedRead ? () => void failedRead.refetch() : undefined}
          error={failedRead?.error}
          divisionGrid={divisionGrid}
          ontology={ontology}
          selectedPlayerId={selectedPlayerId}
          poolPlayerCount={poolPlayers.length}
          invalidPlayerCount={invalidPlayerStates.length}
          canRunBalance={canRunBalance}
          isRunPending={runBalanceMutation.isPending}
          realtimeTopic={balancerRealtimeTopic(tournamentId)}
          currentUserId={currentUserId}
          workspaceId={workspaceId}
          onChangePayload={handleBalancePayloadChange}
          onSelectPlayer={handleSelectPlayer}
          onBrowseExcluded={handleFocusExcludedView}
          onReviewConflicts={handleFocusNeedsFixView}
          onRunBalance={() => runBalanceMutation.mutate()}
        />
      </div>

      <BalancerActionsPanel
        activeVariant={activeVariant}
        canRunBalance={canRunBalance}
        isSavePending={saveBalanceMutation.isPending}
        isExportPending={exportToTournamentMutation.isPending}
        isBalanceSaved={isBalanceSaved}
        isBalanceExported={isBalanceExported}
        canExportRanks={savedBalanceId !== null}
        isExportRanksPending={exportRanksMutation.isPending}
        tournamentId={tournamentId}
        onRunBalance={() => runBalanceMutation.mutate()}
        onSaveBalance={() => saveBalanceMutation.mutate()}
        onExportBalance={startTournamentExport}
        onExportRanks={startRanksExport}
        onCopyNames={handleCopyNames}
        onScreenshot={handleScreenshot}
      />
    </div>
  );

  return (
    <>
      {quickEditPlayer ? (
        <PlayerEditModal
          player={quickEditPlayer}
          registration={quickEditRegistration}
          discipline={tournamentQuery.data?.discipline}
          ontology={ontology}
          divisionGridVersion={divisionGridVersion}
          statusOptions={playerStatusOptions}
          open={editingPlayerId !== null}
          onOpenChange={(open) => {
            if (!open) {
              setEditingPlayerId(null);
            }
          }}
          saving={updatePlayerMutation.isPending}
          onSave={(playerId, payload) => updatePlayerMutation.mutate({ playerId, payload })}
        />
      ) : null}

      <BalancerConfigDrawer
        open={isConfigDrawerOpen}
        onOpenChange={setIsConfigDrawerOpen}
        fields={balancerConfigQuery.data?.fields ?? []}
        config={draftConfig}
        presets={balancerConfigQuery.data?.presets ?? {}}
        presetOptions={presetOptions}
        selectedPreset={selectedPreset}
        selectedPresetLabel={selectedPresetLabel}
        onSelectPreset={handleSelectPreset}
        dirty={isConfigDirty}
        saving={saveConfigMutation.isPending}
        onChange={handleConfigChange}
        onSave={() => saveConfigMutation.mutate(undefined, { onSuccess: () => setIsConfigDrawerOpen(false) })}
        onReset={handleResetConfig}
        onCancel={cancelSettings}
        roleCodes={roleCodes}
        ontology={ontology}
        divisionGrid={divisionGrid}
        topRank={Math.max(
          0,
          ...poolPlayers.flatMap(({ role_entries_json }) =>
            role_entries_json.map(({ is_active, rank_value }) => (is_active ? (rank_value ?? 0) : 0))
          )
        )}
      />

      <BalanceImageExportDialog
        open={isImageExportOpen}
        onOpenChange={setIsImageExportOpen}
        payload={activeVariant?.payload ?? null}
        divisionGrid={divisionGrid}
        ontology={ontology}
        tournamentId={tournamentId}
      />

      <BalancerOperationDialog
        open={isTournamentExportOpen}
        onOpenChange={setIsTournamentExportOpen}
        title={t("operation.exportTitle")}
        description={t("operation.exportDescription")}
        steps={tournamentExportSteps}
        isRunning={exportToTournamentMutation.isPending}
        summary={tournamentExportSummary}
        advisories={exportToTournamentMutation.data?.exportResult.advisories}
        error={tournamentExportError}
        retryLabel={t("operation.retryExport")}
        onRetry={startTournamentExport}
      />

      {exportPrerequisites ? (
        <ConfirmDialog
          open
          onOpenChange={(open) => !open && setExportPrerequisites(null)}
          intent={{
            title: tPath("exportConfirmTitle", { count: exportPrerequisites.length }),
            description: (
              <ol className="list-decimal space-y-1 pl-5">
                {exportPrerequisites.map((step) => (
                  <li key={`${step.node.id}-${step.to}`}>
                    {flowPath.stepLabel(step)}. {tPath(`consequence.${step.node.kind}.${step.to}` as never)}
                  </li>
                ))}
              </ol>
            ),
            confirmLabel: tPath("exportConfirmLabel"),
            tone: "warning"
          }}
          pending={isPreparingExport}
          onConfirm={() => confirmExportPrerequisites(exportPrerequisites)}
        />
      ) : null}

      <BalancerOperationDialog
        open={isJsonImportOpen}
        onOpenChange={setIsJsonImportOpen}
        title={t("operation.importTitle")}
        description={t("operation.importDescription")}
        steps={jsonImportSteps}
        isRunning={importBalanceMutation.isPending}
        summary={jsonImportSummary}
        error={jsonImportError}
        retryLabel={t("operation.retryImport")}
        onRetry={lastJsonImportFile ? () => startJsonImport(lastJsonImportFile) : undefined}
      />

      {/* Renders into the tool top-bar via a portal; returns null when nobody is viewing. */}
      <BalancerPresenceStack userIds={presenceUserIds} workspaceId={workspaceId} />

      <div
        className="flex min-h-0 w-full flex-1 flex-col gap-3"
        onPointerOver={handlePlayerHover}
        onClickCapture={onClickCapture}
      >
        {isWideLayout ? (
          <ResizablePanelGroup orientation="horizontal" className="min-h-0 flex-1">
            {/* v4 reads a bare number as pixels. A sidebar is collapsed exactly when it sits at the rail
                width, which `onResize` reports; both keep their pixels while the teams take the rest. */}
            <ResizablePanel
              panelRef={poolPanelRef}
              id="balancer-pool"
              defaultSize="27%"
              minSize={SIDEBAR_MIN_PX}
              maxSize="45%"
              collapsible
              collapsedSize={RAIL_WIDTH_PX}
              groupResizeBehavior="preserve-pixel-size"
              onResize={({ inPixels }) => setIsPoolSidebarCollapsed(inPixels <= RAIL_WIDTH_PX + 1)}
              className="grid min-h-0"
            >
              {poolElement}
            </ResizablePanel>
            {/* The separator holds the pointer while it is dragged, so the release is its own event wherever it happens. */}
            <ResizableHandle withHandle onPointerUp={savePoolWidth} onKeyUp={savePoolWidth} />
            <ResizablePanel id="balancer-teams" minSize={TEAMS_MIN_PX} className="grid min-h-0 pl-3">
              {balancerContentElement}
            </ResizablePanel>
            {/* There from the start, empty until the tournament is read: a panel joining the group later resets the
                other widths, and the library throws when one is resized in that moment. */}
            <ResizableHandle withHandle onPointerUp={savePlayersWidth} onKeyUp={savePlayersWidth} />
            <ResizablePanel
              panelRef={playersPanelRef}
              id="balancer-players"
              // `defaultSize === collapsedSize` starts the panel collapsed on a first visit.
              defaultSize={RAIL_WIDTH_PX}
              minSize={SIDEBAR_MIN_PX}
              maxSize="45%"
              collapsible
              collapsedSize={RAIL_WIDTH_PX}
              groupResizeBehavior="preserve-pixel-size"
              onResize={({ inPixels }, _id, previous) => {
                const folded = inPixels <= RAIL_WIDTH_PX + 1;
                setIsPlayersSidebarCollapsed(folded);
                // Dragged shut, the card is closed: a rail has nothing of it to show.
                if (folded && previous && previous.inPixels > RAIL_WIDTH_PX + 1) handleCloseInspector();
              }}
              className="grid min-h-0 pl-3"
            >
              {/* Hidden, not unmounted, behind the card: its search and page are still there on return. */}
              <div className={isCardOpen ? "hidden" : "contents"}>{playersElement}</div>
              {cardElement}
            </ResizablePanel>
          </ResizablePanelGroup>
        ) : (
          <div className="grid min-h-0 flex-1 gap-3">
            {poolElement}
            {balancerContentElement}
            {playersElement}
            {cardElement}
          </div>
        )}
      </div>
    </>
  );
}
