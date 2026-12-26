"use client";

import { forwardRef, useCallback, useImperativeHandle, useMemo, useState, type ReactNode } from "react";
import {
  ArrowUpDown,
  Columns3,
  Kanban,
  PanelLeftClose,
  PanelLeftOpen,
  PlusCircle,
  Settings2,
  ShieldX,
  Tag,
  X
} from "lucide-react";
import { useTranslations } from "next-intl";
import { cn } from "@/lib/utils";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@craazzzyyfoxx/admin-kit/ui/dropdown-menu";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { FilterChip, FilterChipGroup } from "@craazzzyyfoxx/admin-kit/ui/filter-chip";
import { TONE_TEXT } from "@craazzzyyfoxx/admin-kit/ui/tone";
import { SearchField } from "@craazzzyyfoxx/admin-kit/ui/search-field";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { PageStateCard } from "@/components/ui/page-state-card";
import type { AdminRegistration, BalancerApplication, WorkspaceBalancerConfig } from "@/types/balancer-admin.types";
import type { StatusMeta } from "@/types/registration.types";
import type { PlayerValidationState, PoolView, PoolSortValue } from "@/components/balancer/balancer-page-helpers";
import { hasBlockingIssues, sortPlayerStates } from "@/components/balancer/balancer-page-helpers";
import { buildPlayerSearchIndex } from "@/components/balancer/workspace-helpers";
import { useSlotLabel } from "@/hooks/useSlotLabel";
import type { RoleOntology } from "@/lib/roster/ontology";
import type { DivisionGrid } from "@/types/workspace.types";
import { PoolPlayerCompactList } from "./PoolPlayerCompactList";
import { PoolTriageBoard } from "./PoolTriageBoard";
import { WorkspaceBalancerConfigDialog } from "./WorkspaceBalancerConfigDialog";

export type BalancingPoolSidebarHandle = {
  focusNeedsFixView: () => void;
  focusExcludedView: () => void;
};

type PoolFilterOption = { value: PoolView; count: number };
type StatusOptionGroups = { system: StatusMeta[]; custom: StatusMeta[] };

const SORT_OPTIONS: PoolSortValue[] = ["division_asc", "division_desc", "name_asc", "added_asc", "added_desc"];

type BalancingPoolSidebarProps = {
  /** Stands for the title where the panel has another list to switch to (the workspace roster). */
  viewSwitch?: ReactNode;
  collapsed?: boolean;
  onToggleCollapsed?: () => void;
  /** The pool has not been read yet: an empty list would claim there is nobody in it. */
  isLoading?: boolean;
  /** Reading the pool failed: nothing is known of it, an empty list included. */
  isFailed?: boolean;
  /** Says so in the list's place and tries again; without it the page says it elsewhere. */
  onRetry?: () => void;
  allPlayerValidationStates: PlayerValidationState[];
  /** The tournament owner's role dictionary: role names, glyphs and tints. `null` while it loads. */
  ontology: RoleOntology | null;
  /** The owner game's grid the rows' division crests resolve in. */
  divisionGrid: DivisionGrid;
  applications: BalancerApplication[];
  registrationsById?: Map<number, AdminRegistration>;
  balancerStatusOptions?: StatusOptionGroups;
  selectedPlayerId: number | null;
  /** Shows the player's card beside the teams. */
  onSelectPlayer: (playerId: number | null) => void;
  /** Opens the editor of the player's roles and ranks. */
  onEditPlayer?: (playerId: number) => void;
  onSetPoolMembership?: (playerId: number, isInPool: boolean) => unknown;
  onSetBalancerStatus?: (playerId: number, balancerStatus: string) => unknown;
  onBulkPoolMembership?: (playerIds: number[], isInPool: boolean) => unknown;
  onBulkBalancerStatus?: (playerIds: number[], balancerStatus: string) => unknown;
  actionsDisabled?: boolean;
  workspaceId?: number;
  workspaceBalancerConfig?: WorkspaceBalancerConfig | null;
};

function BulkStatusMenu({
  statusOptions,
  disabled,
  onChange,
}: Readonly<{
  statusOptions?: StatusOptionGroups;
  disabled?: boolean;
  onChange: (status: string) => void;
}>) {
  const t = useTranslations("balancerTool.pool.sidebar");
  if (!statusOptions) {
    return null;
  }

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" size="xs" disabled={disabled}>
          <Tag aria-hidden="true" />
          {t("status")}
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-52">
        <DropdownMenuLabel>{t("setStatus")}</DropdownMenuLabel>
        {statusOptions.system.map((option) => (
          <DropdownMenuItem key={option.value} onClick={() => onChange(option.value)}>
            {option.name}
          </DropdownMenuItem>
        ))}
        {statusOptions.custom.length > 0 ? <DropdownMenuSeparator /> : null}
        {statusOptions.custom.map((option) => (
          <DropdownMenuItem key={option.value} onClick={() => onChange(option.value)}>
            {option.name}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export const BalancingPoolSidebar = forwardRef<BalancingPoolSidebarHandle, BalancingPoolSidebarProps>(
  function BalancingPoolSidebar(
    {
      viewSwitch,
      collapsed = false,
      onToggleCollapsed,
      isLoading = false,
      isFailed = false,
      onRetry,
      allPlayerValidationStates,
      ontology,
      divisionGrid,
      applications,
      registrationsById,
      balancerStatusOptions,
      selectedPlayerId,
      onSelectPlayer,
      onEditPlayer,
      onSetPoolMembership,
      onSetBalancerStatus,
      onBulkPoolMembership,
      onBulkBalancerStatus,
      actionsDisabled = false,
      workspaceId,
      workspaceBalancerConfig,
    },
    ref,
  ) {
    const t = useTranslations("balancerTool.pool");
    const tCommon = useTranslations("common");
    const slotLabel = useSlotLabel(ontology);
    const isPoolKnown = !isLoading && !isFailed;
    const [poolView, setPoolView] = useState<PoolView>("all");
    const [configDialogOpen, setConfigDialogOpen] = useState(false);
    const [poolSort, setPoolSort] = useState<PoolSortValue>("division_asc");
    const [searchQuery, setSearchQuery] = useState("");
    const [isTriageBoardOpen, setIsTriageBoardOpen] = useState(false);
    const [selectedIds, setSelectedIds] = useState<Set<number>>(() => new Set());

    useImperativeHandle(ref, () => ({
      focusNeedsFixView: () => setPoolView("needs_fix"),
      focusExcludedView: () => {
        setPoolView("excluded");
        setSearchQuery("");
      },
    }));

    const applicationsById = useMemo(() => new Map(applications.map((a) => [a.id, a])), [applications]);

    const poolPlayers = useMemo(
      () => allPlayerValidationStates.filter((s) => s.player.is_in_pool),
      [allPlayerValidationStates],
    );
    const excludedPlayers = useMemo(
      () => allPlayerValidationStates.filter((s) => !s.player.is_in_pool),
      [allPlayerValidationStates],
    );
    const readyPlayers = useMemo(
      () => poolPlayers.filter((s) => !hasBlockingIssues(s.issues)),
      [poolPlayers],
    );
    const invalidPlayers = useMemo(
      () => poolPlayers.filter((s) => hasBlockingIssues(s.issues)),
      [poolPlayers],
    );
    // Excluded players too, as the filter lists them.
    const rankDeltaPlayers = useMemo(
      () => allPlayerValidationStates.filter((s) => s.issues.some((i) => i.code === "rank_delta_warning")),
      [allPlayerValidationStates],
    );

    const normalizedSearchQuery = searchQuery.trim().toLowerCase();

    const filteredPoolPlayerStates = useMemo(() => {
      const hideFromPool =
        workspaceBalancerConfig?.rank_delta_threshold != null &&
        workspaceBalancerConfig.rank_delta_hide_from_pool;

      const nextStates = allPlayerValidationStates.filter((state) => {
        if (poolView === "rank_delta") {
          if (!state.issues.some((i) => i.code === "rank_delta_warning")) return false;
        } else if (poolView === "excluded") {
          if (state.player.is_in_pool) return false;
        } else {
          if (!state.player.is_in_pool) return false;
          if (hideFromPool && state.issues.some((i) => i.code === "rank_delta_warning")) return false;
          if (poolView === "ready" && hasBlockingIssues(state.issues)) return false;
          if (poolView === "needs_fix" && !hasBlockingIssues(state.issues)) return false;
        }
        if (!normalizedSearchQuery) return true;
        return buildPlayerSearchIndex(
          state.player,
          applicationsById.get(state.player.application_id) ?? null,
          slotLabel,
        ).includes(normalizedSearchQuery);
      });
      return sortPlayerStates(nextStates, poolSort);
    }, [allPlayerValidationStates, applicationsById, normalizedSearchQuery, poolSort, poolView, slotLabel, workspaceBalancerConfig]);

    // From fine to out; in this order the five also stand in two rows of a 320px panel.
    const poolFilterOptions: PoolFilterOption[] = [
      { value: "all", count: poolPlayers.length },
      { value: "ready", count: readyPlayers.length },
      ...(workspaceBalancerConfig?.rank_delta_threshold != null
        ? [{ value: "rank_delta" as PoolView, count: rankDeltaPlayers.length }]
        : []),
      { value: "needs_fix", count: invalidPlayers.length },
      { value: "excluded", count: excludedPlayers.length },
    ];
    // A filter that would show nothing, or the whole pool again, is no choice; the one that is on always stays.
    const visibleFilterOptions = poolFilterOptions.filter(
      ({ value, count }) =>
        value === "all" || value === poolView || (count > 0 && !(value === "ready" && count === poolPlayers.length)),
    );

    // Nobody to list at all comes before the search, and the search before the view: each text names its own way out.
    const emptyState =
      allPlayerValidationStates.length === 0 ? "none" : normalizedSearchQuery.length > 0 ? "search" : poolView;

    const validPlayerIds = useMemo(
      () => new Set(allPlayerValidationStates.map((state) => state.player.id)),
      [allPlayerValidationStates],
    );
    const effectiveSelectedIds = useMemo(
      () => new Set([...selectedIds].filter((id) => validPlayerIds.has(id))),
      [selectedIds, validPlayerIds],
    );
    const selectedPlayerIds = useMemo(() => Array.from(effectiveSelectedIds), [effectiveSelectedIds]);
    const selectedCount = effectiveSelectedIds.size;
    const hasStatusActions =
      balancerStatusOptions != null &&
      balancerStatusOptions.system.length + balancerStatusOptions.custom.length > 0;

    const visibleCount = filteredPoolPlayerStates.length;

    // Stable identity keeps the memoized pool rows from re-rendering on every sidebar update.
    const toggleSelectedPlayer = useCallback((playerId: number) => {
      setSelectedIds((current) => {
        const next = new Set(current);
        if (next.has(playerId)) {
          next.delete(playerId);
        } else {
          next.add(playerId);
        }
        return next;
      });
    }, []);

    const selectAllVisible = () =>
      setSelectedIds(new Set(filteredPoolPlayerStates.map(({ player }) => player.id)));

    const clearSelection = () => setSelectedIds(new Set());

    const runBulkPoolMembership = async (isInPool: boolean) => {
      if (!onBulkPoolMembership || selectedPlayerIds.length === 0) return;
      try {
        await onBulkPoolMembership(selectedPlayerIds, isInPool);
        clearSelection();
      } catch {
        // Mutation callbacks own the user-facing error toast.
      }
    };

    const runBulkBalancerStatus = async (balancerStatus: string) => {
      if (!onBulkBalancerStatus || selectedPlayerIds.length === 0) return;
      try {
        await onBulkBalancerStatus(selectedPlayerIds, balancerStatus);
        clearSelection();
      } catch {
        // Mutation callbacks own the user-facing error toast.
      }
    };

    if (collapsed) {
      return (
        <Card className="flex min-h-0 min-w-0 flex-col items-center gap-3 p-2">
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-expanded={false}
            title={t("sidebar.expand")}
            aria-label={t("sidebar.expand")}
            onClick={onToggleCollapsed}
          >
            <PanelLeftOpen aria-hidden="true" />
          </Button>
          <div className="flex flex-1 flex-col items-center gap-2 pt-1">
            <Columns3 className="size-4 text-[color:var(--aqt-fg-dim)]" aria-hidden="true" />
            <Eyebrow as="div" tone="dim" className="text-center [writing-mode:vertical-rl]">
              {t("sidebar.railLabel")}
            </Eyebrow>
          </div>
          <div className="flex flex-col items-center gap-1.5 text-label tabular-nums">
            <span className="text-[color:var(--aqt-fg-muted)]">{poolPlayers.length}</span>
            {invalidPlayers.length > 0 ? (
              <span
                className={TONE_TEXT.warning}
                title={t("sidebar.needFixCount", { count: invalidPlayers.length })}
              >
                {invalidPlayers.length}
              </span>
            ) : null}
          </div>
        </Card>
      );
    }

    return (
      <Card role="region" aria-label={t("sidebar.title")} className="flex min-h-0 min-w-0 flex-col p-3">
        <div className="mb-2 flex items-center justify-between gap-2">
          {viewSwitch ?? (
            <Eyebrow as="h2" tone="dim">
              {t("sidebar.title")}
            </Eyebrow>
          )}
          <div className="flex shrink-0 items-center gap-0.5">
            {workspaceId != null ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                title={t("sidebar.settings")}
                aria-label={t("sidebar.settings")}
                onClick={() => setConfigDialogOpen(true)}
              >
                <Settings2 aria-hidden="true" />
              </Button>
            ) : null}
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={allPlayerValidationStates.length === 0}
              title={t("sidebar.openTriage")}
              aria-label={t("sidebar.openTriage")}
              onClick={() => setIsTriageBoardOpen(true)}
            >
              <Kanban aria-hidden="true" />
            </Button>
            {/* Stacked layouts pass no handler: a full-width vertical rail is not a
                usable collapsed state, so the control is absent rather than inert. */}
            {onToggleCollapsed ? (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-expanded
                title={t("sidebar.collapse")}
                aria-label={t("sidebar.collapse")}
                onClick={onToggleCollapsed}
              >
                <PanelLeftClose aria-hidden="true" />
              </Button>
            ) : null}
          </div>
        </div>

        <div className="space-y-2">
          <div className="flex items-center gap-1.5">
            <SearchField
              containerClassName="min-w-0 flex-1"
              value={searchQuery}
              onValueChange={setSearchQuery}
              label={t("sidebar.searchLabel")}
              placeholder={t("sidebar.searchPlaceholder")}
              autoComplete="off"
            />
            {/* An icon, so the search keeps its room in a 260px panel: the order is set once, the search all day. */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button
                  type="button"
                  variant="outline"
                  size="icon-toolbar"
                  title={t(`sidebar.sort.${poolSort}`)}
                  aria-label={`${t("sidebar.sortLabel")}: ${t(`sidebar.sort.${poolSort}`)}`}
                >
                  <ArrowUpDown aria-hidden="true" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuLabel>{t("sidebar.sortLabel")}</DropdownMenuLabel>
                <DropdownMenuRadioGroup value={poolSort} onValueChange={(value) => setPoolSort(value as PoolSortValue)}>
                  {SORT_OPTIONS.map((option) => (
                    <DropdownMenuRadioItem key={option} value={option}>
                      {t(`sidebar.sort.${option}`)}
                    </DropdownMenuRadioItem>
                  ))}
                </DropdownMenuRadioGroup>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>

          {/* The only place the pool's counts are said: the top bar has no counters of its own. */}
          <FilterChipGroup label={t("sidebar.filterLabel")} className="gap-1.5">
            {(isPoolKnown ? visibleFilterOptions : []).map((option) => (
              <FilterChip
                key={option.value}
                active={option.value === poolView}
                count={option.count}
                aria-label={option.value === "rank_delta" ? t("sidebar.rankDeltaAnnounced") : undefined}
                onClick={() => setPoolView(option.value)}
                accent={option.value === "needs_fix" ? "var(--aqt-amber)" : undefined}
                className={cn(
                  "gap-1.5 px-2",
                  option.value === "needs_fix" && option.value !== poolView && TONE_TEXT.warning
                )}
              >
                {t(`view.${option.value}`)}
              </FilterChip>
            ))}
          </FilterChipGroup>

          {selectedCount > 0 ? (
            <div className="space-y-1.5 border-t border-[color:var(--aqt-border)] pt-2">
              <div className="flex items-center gap-1.5">
                <span className="text-label font-medium tabular-nums text-[color:var(--aqt-fg-muted)]">
                  {t("sidebar.selectedCount", { count: selectedCount })}
                </span>
                {selectedCount < filteredPoolPlayerStates.length ? (
                  <Button type="button" variant="ghost" size="xs" onClick={selectAllVisible}>
                    {t("sidebar.selectAll", { count: filteredPoolPlayerStates.length })}
                  </Button>
                ) : null}
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="ml-auto"
                  title={t("sidebar.clearSelection")}
                  aria-label={t("sidebar.clearSelection")}
                  onClick={clearSelection}
                >
                  <X aria-hidden="true" />
                </Button>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={actionsDisabled || !onBulkPoolMembership}
                  onClick={() => runBulkPoolMembership(true)}
                >
                  <PlusCircle aria-hidden="true" />
                  {t("sidebar.include")}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  disabled={actionsDisabled || !onBulkPoolMembership}
                  onClick={() => runBulkPoolMembership(false)}
                >
                  <ShieldX aria-hidden="true" />
                  {t("card.exclude")}
                </Button>
                <BulkStatusMenu
                  statusOptions={balancerStatusOptions}
                  disabled={actionsDisabled || !onBulkBalancerStatus || !hasStatusActions}
                  onChange={runBulkBalancerStatus}
                />
              </div>
            </div>
          ) : null}
        </div>

        <p role="status" aria-live="polite" className="sr-only">
          {isPoolKnown ? t("sidebar.shown", { count: visibleCount }) : ""}
        </p>

        <div className="mt-2.5 flex min-h-0 flex-1 flex-col">
          {isFailed ? (
            onRetry && (
              <PageStateCard
                state="error"
                title={tCommon("loadError")}
                actionLabel={tCommon("retry")}
                onAction={onRetry}
                className="px-4 py-8"
              />
            )
          ) : isLoading ? (
            <div aria-hidden className="space-y-0.5 overflow-hidden">
              {[0, 1, 2, 3, 4, 5].map((row) => (
                <Skeleton key={row} className="h-13 w-full rounded-lg" />
              ))}
            </div>
          ) : (
            <PoolPlayerCompactList
              playerStates={filteredPoolPlayerStates}
              ontology={ontology}
              divisionGrid={divisionGrid}
              registrationsById={registrationsById}
              statusOptions={balancerStatusOptions}
              selectedPlayerId={selectedPlayerId}
              selectedBulkIds={effectiveSelectedIds}
              onToggleBulkSelection={toggleSelectedPlayer}
              onSelectPlayer={onSelectPlayer}
              onEditPlayer={onEditPlayer}
              onSetPoolMembership={onSetPoolMembership}
              onSetBalancerStatus={onSetBalancerStatus}
              actionsDisabled={actionsDisabled}
              emptyTitle={t(`sidebar.empty.${emptyState}.title`)}
              emptyDescription={t(`sidebar.empty.${emptyState}.description`)}
            />
          )}
        </div>

        <PoolTriageBoard
          open={isTriageBoardOpen}
          onOpenChange={setIsTriageBoardOpen}
          playerStates={allPlayerValidationStates}
          ontology={ontology}
          divisionGrid={divisionGrid}
          registrationsById={registrationsById}
          statusOptions={balancerStatusOptions}
          selectedPlayerId={selectedPlayerId}
          onSelectPlayer={(playerId) => {
            onSelectPlayer(playerId);
            if (playerId !== null) {
              setIsTriageBoardOpen(false);
            }
          }}
          onEditPlayer={
            onEditPlayer
              ? (playerId) => {
                  onEditPlayer(playerId);
                  setIsTriageBoardOpen(false);
                }
              : undefined
          }
          onSetPoolMembership={onSetPoolMembership}
          onSetBalancerStatus={onSetBalancerStatus}
          actionsDisabled={actionsDisabled}
        />

        {workspaceId != null ? (
          <WorkspaceBalancerConfigDialog
            workspaceId={workspaceId}
            config={workspaceBalancerConfig}
            open={configDialogOpen}
            onOpenChange={setConfigDialogOpen}
          />
        ) : null}
      </Card>
    );
  },
);
