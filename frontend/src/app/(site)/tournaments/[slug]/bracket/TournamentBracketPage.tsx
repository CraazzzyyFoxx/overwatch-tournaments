"use client";

import { useContext, useMemo } from "react";
import { useSearchParams } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { LinkTabs } from "@/components/kit/LinkTabs";
import { ConnectionIndicator } from "@/components/realtime/ConnectionIndicator";
import { EncounterEditDialog } from "@/components/tournaments/EncounterEditDialog";
import { MatchReportDialog } from "@/components/tournaments/MatchReportDialog";
import { floatingGlassClass } from "@/components/ui/dock";
import { OnAirContext } from "@/hooks/cast/useTournamentCast";
import { useTournamentQuery } from "@/hooks/useTournamentClientData";
import { bracketBranches, branchOf } from "@/lib/flow/branches";
import { standingsCuts } from "@/lib/flow/standingsCuts";
import { pickCurrentStage } from "@/lib/tournament/stages";
import { isTournamentStatusEnded } from "@/lib/tournament/status";
import { tournamentHref } from "@/lib/tournament/url";
import { cn } from "@/lib/utils";
import { useRealtimeStore } from "@/stores/realtime.store";
import { FFA_STAGE_TYPES, INDIVIDUAL_SWISS_STAGE_TYPES } from "@/lib/bracket/projection";
import type { Tournament } from "@/types/tournament.types";
import type { Encounter } from "@/types/encounter.types";

import { TournamentPageState } from "../_components/TournamentPageState";
import { TournamentBracketSkeleton } from "../_components/TournamentSkeletons";
import { UpdatingBadge } from "../_components/UpdatingBadge";
import { useTournamentStreamsQuery } from "../_hooks/useTournamentStreams";
import { flowQueryOptions } from "../_queries/flow";
import { createBracketQueryPlan, deriveBracketLoadState } from "./bracketData";
import { buildLiveTeamStreams } from "./bracketLiveStreams";
import {
  buildBracketTabs,
  buildGroupStagePanels,
  embeddablePanelKey,
  tabNamesStage,
  selectBracketStages
} from "./bracketStages.model";
import { EliminationStagePanel } from "./EliminationStagePanel";
import { EmbedBracket } from "./EmbedBracket";
import { FfaStagePanel } from "./FfaStagePanel";
import { GroupStagePanel } from "./GroupStagePanel";
import { IndividualSwissStagePanel } from "./IndividualSwissStagePanel";
import { useBracketActions, useBracketViewer } from "./useBracketActions";
// Re-exported purely so TournamentBracketPage.test.ts's dynamic-import probe
// (`bracketModule.getBracketRefetchInterval?.(status)`) can assert the
// lifecycle polling policy without reaching into bracketData.ts directly.
export { getBracketRefetchInterval } from "./bracketData";

function TournamentBracketView({ tournament }: Readonly<{ tournament: Tournament }>) {
  const t = useTranslations();
  const searchParams = useSearchParams();
  const selectedStageParam = searchParams.get("stage");
  const viewParam = searchParams.get("view");
  // `?match=` deep link from the overview and matches sections: the bracket
  // scrolls that node into view and outlines it. Non-numeric → ignored.
  const matchParam = Number(searchParams.get("match"));
  const highlightMatchId = Number.isInteger(matchParam) && matchParam > 0 ? matchParam : null;

  const connectionState = useRealtimeStore((s) => s.connectionState);
  const viewer = useBracketViewer(tournament.workspace_id);

  const initialQueryPlan = useMemo(
    () => createBracketQueryPlan(tournament, selectedStageParam),
    [selectedStageParam, tournament]
  );
  const stagesQuery = useQuery(initialQueryPlan.stages);
  const queryPlan = useMemo(
    () => createBracketQueryPlan(tournament, selectedStageParam, stagesQuery.data),
    [selectedStageParam, stagesQuery.data, tournament]
  );
  const encountersQuery = useQuery(queryPlan.encounters);
  const standingsQuery = useQuery(queryPlan.standings);
  // A stage the organizer generated ahead of time (`is_published=false`) is a
  // preview: shown to everyone with a badge, look-only (`isStagePreview` — the
  // panels drop every link and action for it).
  const stages = useMemo(() => stagesQuery.data ?? [], [stagesQuery.data]);
  const stageById = useMemo(() => new Map(stages.map((stage) => [stage.id, stage])), [stages]);

  // Read-only consumer of the stream cache the tournament shell already owns:
  // `TournamentClientLayout` is subscribed to `tournament:{id}:streams` and
  // invalidates `tournamentQueryKeys.streams(id)` on every event. A second
  // subscription here, or a second `useQuery` declaring the same key with its own
  // options, would be a rival updater of one cache entry — so this reuses the
  // shared hook and lets the layout stay the only writer.
  const streamsQuery = useTournamentStreamsQuery(tournament.id);
  const liveTeamStreams = useMemo(
    () => buildLiveTeamStreams(streamsQuery.data),
    [streamsQuery.data]
  );

  const air = useContext(OnAirContext);

  const actions = useBracketActions({
    tournament,
    viewer,
    stageById,
    encountersQueryKey: queryPlan.encounters.queryKey
  });

  // The flow only groups the bracket by branch; when it fails to load, the stages still render ungrouped.
  const flowQuery = useQuery(flowQueryOptions(tournament));
  const branches = useMemo(() => bracketBranches(flowQuery.data), [flowQuery.data]);
  const branch = branchOf(branches, queryPlan.initialStageId);
  const selection = selectBracketStages(
    branch ? stages.filter((stage) => branch.stageIds.includes(stage.id)) : stages,
    viewParam,
    queryPlan.initialStageId
  );
  const { activeStages, activeGroupStages, groupStages, eliminationStages, shouldShowGroupStage } =
    selection;

  const stageIdsWithMatches = useMemo(
    () => new Set((encountersQuery.data?.results ?? []).map((encounter) => encounter.stage_id)),
    [encountersQuery.data?.results]
  );

  const bracketTabs = useMemo(
    () =>
      buildBracketTabs({
        tournament,
        groupStages,
        eliminationStages,
        activeStageId: queryPlan.initialStageId ?? undefined,
        viewParam,
        matchCountsKnown: encountersQuery.data !== undefined,
        stageIdsWithMatches,
        labels: { groupStage: t("common.groupStage"), playoff: t("common.playoff") }
      }),
    [
      groupStages,
      eliminationStages,
      queryPlan.initialStageId,
      encountersQuery.data,
      stageIdsWithMatches,
      viewParam,
      tournament,
      t
    ]
  );

  const allEncounters = encountersQuery.data;
  const allStandings = useMemo(() => standingsQuery.data ?? [], [standingsQuery.data]);

  const groupStagePanels = useMemo(
    () => buildGroupStagePanels(activeGroupStages, allEncounters?.results ?? [], allStandings),
    [activeGroupStages, allEncounters?.results, allStandings]
  );

  const encountersByStage = useMemo(() => {
    const map = new Map<number, Encounter[]>();
    for (const stage of activeStages) {
      map.set(
        stage.id,
        (allEncounters?.results ?? []).filter((encounter) => encounter.stage_id === stage.id)
      );
    }
    return map;
  }, [activeStages, allEncounters?.results]);

  const playoffStandings = useMemo(
    () =>
      allStandings.filter((standing) =>
        ["single_elimination", "double_elimination"].includes(standing.stage?.stage_type ?? "")
      ),
    [allStandings]
  );

  const retryQueries = () => {
    const requests: Array<Promise<unknown>> = [stagesQuery.refetch()];
    if (queryPlan.initialStageId != null) {
      requests.push(encountersQuery.refetch(), standingsQuery.refetch());
    }
    void Promise.all(requests);
  };
  const loadState = deriveBracketLoadState({
    hasStageId: queryPlan.initialStageId != null,
    stages: {
      hasData: stagesQuery.data !== undefined,
      isPending: stagesQuery.isPending,
      isError: stagesQuery.isError,
      isFetching: stagesQuery.isFetching
    },
    encounters: {
      hasData: encountersQuery.data !== undefined,
      isPending: encountersQuery.isPending,
      isError: encountersQuery.isError,
      isFetching: encountersQuery.isFetching
    },
    standings: {
      hasData: standingsQuery.data !== undefined,
      isPending: standingsQuery.isPending,
      isError: standingsQuery.isError,
      isFetching: standingsQuery.isFetching
    }
  });

  if (loadState.kind === "initial-error") {
    return <TournamentPageState state="initial-error" error={[stagesQuery.error, encountersQuery.error, standingsQuery.error]} onRetry={retryQueries} />;
  }

  if (loadState.kind === "initial-loading") {
    return <TournamentBracketSkeleton />;
  }

  const embed = <EmbedBracket tournament={tournament} />;
  const embedPanelKey = embeddablePanelKey(groupStagePanels);

  const content = (
    <>
      {/* Only a lost connection is worth a mark over the bracket: a green dot in the corner of the window said nothing. */}
      <ConnectionIndicator
        connectionState={connectionState}
        className={
          connectionState === "reconnecting"
            ? cn(
                floatingGlassClass,
                "pointer-events-none fixed bottom-[calc(1rem+var(--aqt-bottom-nav-h)+var(--foot-clear,0px))] start-[calc(1rem+var(--aqt-page-start))] z-30 px-3 py-2"
              )
            : "sr-only"
        }
      />
      <div className="grid w-full min-w-0 max-w-full gap-4 *:min-w-0" data-page-section="bracket">
        {loadState.isUpdating && loadState.kind !== "refresh-error" ? <UpdatingBadge /> : null}
        {branches.length > 1 ? (
          <LinkTabs
            variant="pill"
            ariaLabel={t("tournamentDetail.bracketBranches")}
            activeKey={branch?.key ?? ""}
            items={branches.map((item) => {
              const branchStages = stages.filter((stage) => item.stageIds.includes(stage.id));
              const target = pickCurrentStage(branchStages, tournament.status) ?? branchStages[0];
              return {
                key: item.key,
                label: item.label,
                href: tournamentHref(tournament, target ? `/bracket?stage=${target.id}` : "/bracket")
              };
            })}
          />
        ) : null}
        {activeStages.length > 0 ? (
          <div className="space-y-6">
            {shouldShowGroupStage
              ? groupStagePanels.map((panel, index) =>
                  FFA_STAGE_TYPES.includes(panel.stage.stage_type) ? (
                    <FfaStagePanel
                      key={panel.key}
                      tournamentId={tournament.id}
                      stage={panel.stage}
                      flow={flowQuery.data}
                      bracketTabs={index === 0 ? bracketTabs : undefined}
                    />
                  ) : INDIVIDUAL_SWISS_STAGE_TYPES.includes(panel.stage.stage_type) ? (
                    <IndividualSwissStagePanel
                      key={panel.key}
                      tournament={tournament}
                      stage={panel.stage}
                      bracketTabs={index === 0 ? bracketTabs : undefined}
                      streams={streamsQuery.data}
                      air={air}
                    />
                  ) : (
                    <GroupStagePanel
                      key={panel.key}
                      stage={panel.stage}
                      stageItem={panel.stageItem}
                      encounters={panel.encounters}
                      standings={panel.standings}
                      stages={stages}
                      cuts={standingsCuts(
                        flowQuery.data,
                        panel.stage,
                        panel.stageItem?.id ?? panel.standings[0]?.stage_item_id
                      )}
                      onEdit={actions.handleEdit}
                      onReport={actions.handleReport}
                      canEdit={actions.canEdit}
                      canReport={actions.canReport}
                      onSwapSlots={actions.handleSwapSlots}
                      bracketTabs={index === 0 ? bracketTabs : undefined}
                      showStageName={!tabNamesStage(bracketTabs, panel.stage)}
                      action={panel.key === embedPanelKey ? embed : undefined}
                      liveTeamStreams={liveTeamStreams}
                      air={air}
                      defaultView={viewParam === "standings" ? "standings" : "matches"}
                      highlightMatchId={highlightMatchId}
                    />
                  )
                )
              : activeStages.map((stage, index) => {
                  const encounters = encountersByStage.get(stage.id) ?? [];

                  const stagePlayoffStandings = playoffStandings.filter(
                    (standing) => standing.stage_id === stage.id
                  );

                  return (
                    <EliminationStagePanel
                      key={stage.id}
                      stage={stage}
                      encounters={encounters}
                      workspaceId={tournament.workspace_id}
                      standings={stagePlayoffStandings}
                      stages={stages}
                      bracketTabs={bracketTabs}
                      action={index === 0 ? embed : undefined}
                      defaultView={viewParam === "standings" ? "standings" : "bracket"}
                      crownTop={isTournamentStatusEnded(tournament.status)}
                      onEdit={actions.handleEdit}
                      onReport={actions.handleReport}
                      canEdit={actions.canEdit}
                      canReport={actions.canReport}
                      onSwapSlots={actions.handleSwapSlots}
                      liveTeamStreams={liveTeamStreams}
                      air={air}
                      highlightMatchId={highlightMatchId}
                    />
                  );
                })}
          </div>
        ) : (
          <TournamentPageState state="empty" />
        )}

        {actions.editEncounter && (
          <EncounterEditDialog
            open={!!actions.editEncounter}
            onOpenChange={(open) => {
              if (!open) actions.setEditEncounter(null);
            }}
            encounter={actions.editEncounter}
            canEditStructure={viewer.canEditStructure}
            stageType={stageById.get(actions.editEncounter.stage_id ?? -1)?.stage_type ?? null}
          />
        )}

        {actions.reportEncounter && (
          <MatchReportDialog
            open={!!actions.reportEncounter}
            onOpenChange={(open) => {
              if (!open) actions.setReportEncounter(null);
            }}
            encounter={actions.reportEncounter}
          />
        )}
      </div>
    </>
  );

  if (loadState.kind === "refresh-error") {
    return (
      <TournamentPageState
        state="refresh-error"
        onRetry={retryQueries}
        isUpdating={loadState.isUpdating}
      >
        {content}
      </TournamentPageState>
    );
  }

  return content;
}

/**
 * Resolves the shared tournament overview so the route file stays a thin
 * server boundary, matching every other tournament sub-route. The overview is
 * hydrated by that boundary, so this is a cache read in practice — the guards
 * below only fire if that contract ever changes.
 */
export default function TournamentBracketPage({ slug }: Readonly<{ slug: string }>) {
  // Keyed by `slug`: shares TournamentClientLayout's overview cache entry.
  const tournamentQuery = useTournamentQuery(slug);

  if (!tournamentQuery.data) {
    if (tournamentQuery.isError) {
      return (
        <TournamentPageState state="initial-error" error={tournamentQuery.error} onRetry={() => void tournamentQuery.refetch()} />
      );
    }
    return <TournamentBracketSkeleton />;
  }

  return <TournamentBracketView tournament={tournamentQuery.data} />;
}
