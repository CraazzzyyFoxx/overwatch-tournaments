import { queryOptions } from "@tanstack/react-query";

import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { pickCurrentStage } from "@/lib/tournament/stages";
import encounterService from "@/services/encounter.service";
import tournamentService from "@/services/tournament.service";
import { seatAt, seatsBySlot } from "@/lib/encounter/seats";
import type { Encounter, EncounterTeam } from "@/types/encounter.types";
import type { Stage, StageSummary, Tournament, TournamentStatus } from "@/types/tournament.types";

/** One seat of one cached encounter, as the optimistic swap names it. */
export interface SlotAddress {
  encounterId: number;
  slot: number;
}

/**
 * The cached encounter list after two seats exchange teams — what the server's
 * `swap-slot` will return, applied ahead of it so the dropped team lands where
 * it was dropped instead of snapping back for a round trip. Handles the
 * same-encounter flip (slot 1 ↔ slot 2) and leaves every other row untouched.
 * An empty seat moves its team without leaving a seat behind.
 */
export function swapSlotTeams(
  encounters: readonly Encounter[],
  source: SlotAddress,
  target: SlotAddress
): Encounter[] {
  const seatOf = (encounter: Encounter, slot: number) => seatAt(encounter.teams, slot);
  /** `encounter`'s seat at `slot` replaced by `incoming` (re-seated), or emptied when null. */
  const place = (encounter: Encounter, slot: number, incoming: EncounterTeam | null): Encounter => {
    const others = encounter.teams.filter((seat) => seat.slot !== slot);
    return {
      ...encounter,
      teams: seatsBySlot(incoming === null ? others : [...others, { ...incoming, slot }])
    };
  };

  const sourceRow = encounters.find((encounter) => encounter.id === source.encounterId);
  const targetRow = encounters.find((encounter) => encounter.id === target.encounterId);
  if (!sourceRow || !targetRow) return [...encounters];
  const fromSource = seatOf(sourceRow, source.slot);
  const fromTarget = seatOf(targetRow, target.slot);

  return encounters.map((encounter) => {
    let next = encounter;
    if (encounter.id === source.encounterId) next = place(next, source.slot, fromTarget);
    if (encounter.id === target.encounterId) next = place(next, target.slot, fromSource);
    return next;
  });
}

export function getBracketRefetchInterval(status: TournamentStatus): number | false {
  return status === "live" ? 15_000 : false;
}

/**
 * A stage the organizer generated ahead of its start (`is_published=false`,
 * not yet `completed`). Everyone sees it, look-only: no match links, edits,
 * reports or rearranging -- the backend rejects captain reports/veto for it
 * regardless (`shared.services.bracket.usability.is_encounter_live`).
 */
export function isStagePreview(stage: StageSummary): boolean {
  return !stage.is_published && stage.status !== "completed";
}

/**
 * Whether a captain report action is available for an encounter's stage: not
 * while it is a preview. `undefined` (stage not yet loaded, or a scrim
 * encounter with no stage) defaults to reportable so a data-loading race never
 * hides a legitimate action.
 */
export function isStageReportable(stage: StageSummary | undefined): boolean {
  return stage === undefined || !isStagePreview(stage);
}

function requestedStageId(value: string | null): number | null {
  if (value == null || !/^\d+$/.test(value)) return null;
  const id = Number(value);
  return Number.isSafeInteger(id) && id > 0 ? id : null;
}

function selectBracketStageId(
  stages: readonly StageSummary[],
  status: TournamentStatus,
  selectedStageParam: string | null
): number | null {
  const requestedId = requestedStageId(selectedStageParam);
  const requested =
    requestedId == null ? undefined : stages.find((stage) => stage.id === requestedId);

  return requested?.id ?? pickCurrentStage(stages, status)?.id ?? null;
}

/** Every duel of the tournament, without its maps: the bracket's entry, which the overview reads too. */
export function bracketEncountersQueryOptions(
  tournament: Pick<Tournament, "id" | "workspace_id" | "status">
) {
  return queryOptions({
    queryKey: tournamentQueryKeys.encounters(tournament.id, tournament.workspace_id),
    queryFn: () =>
      encounterService.getAll(
        1,
        "",
        tournament.id,
        -1,
        undefined,
        undefined,
        tournament.workspace_id
      ),
    refetchInterval: getBracketRefetchInterval(tournament.status),
    refetchIntervalInBackground: false
  });
}

export function createBracketQueryPlan(
  tournament: Tournament,
  selectedStageParam: string | null,
  fullStages?: readonly Stage[]
) {
  const availableStages = fullStages ?? tournament.stages;
  const initialStageId = selectBracketStageId(availableStages, tournament.status, selectedStageParam);
  const hasTournament = Number.isSafeInteger(tournament.id) && tournament.id > 0;
  const hasStage = initialStageId != null;
  const refetchInterval = getBracketRefetchInterval(tournament.status);

  return {
    initialStageId,
    stages: queryOptions({
      queryKey: tournamentQueryKeys.stages(tournament.id),
      queryFn: () => tournamentService.getStages(tournament.id),
      enabled: hasTournament
    }),
    encounters: queryOptions({
      ...bracketEncountersQueryOptions(tournament),
      enabled: hasTournament && hasStage
    }),
    standings: queryOptions({
      queryKey: tournamentQueryKeys.bracketStandings(tournament.id, tournament.workspace_id),
      queryFn: () =>
        tournamentService.getStandings(tournament.id, {
          workspaceId: tournament.workspace_id,
          includeMatchesHistory: true,
          includeTeamGroup: true
        }),
      enabled: hasTournament && hasStage,
      refetchInterval,
      refetchIntervalInBackground: false
    })
  };
}

interface BracketQuerySnapshot {
  hasData: boolean;
  isPending: boolean;
  isError: boolean;
  isFetching: boolean;
}

interface BracketLoadInput {
  hasStageId: boolean;
  stages: BracketQuerySnapshot;
  encounters: BracketQuerySnapshot;
  standings: BracketQuerySnapshot;
}

export type BracketLoadState =
  | { kind: "initial-loading"; isUpdating: boolean }
  | { kind: "initial-error"; isUpdating: boolean }
  | { kind: "refresh-error"; isUpdating: boolean }
  | { kind: "ready"; isUpdating: boolean };

export function deriveBracketLoadState(input: BracketLoadInput): BracketLoadState {
  const relevantQueries = input.hasStageId
    ? [input.stages, input.encounters, input.standings]
    : [input.stages];
  const isUpdating = relevantQueries.some((query) => query.isFetching);

  if (relevantQueries.some((query) => query.isError && !query.hasData)) {
    return { kind: "initial-error", isUpdating };
  }

  if (relevantQueries.some((query) => query.isPending && !query.hasData)) {
    return { kind: "initial-loading", isUpdating };
  }

  if (relevantQueries.some((query) => query.isError)) {
    return { kind: "refresh-error", isUpdating };
  }

  return { kind: "ready", isUpdating };
}
