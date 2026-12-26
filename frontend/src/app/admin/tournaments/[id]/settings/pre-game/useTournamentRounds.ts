"use client";

import { useMemo } from "react";
import { useQueries } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { useBracketRoundLabel } from "@/hooks/useBracketRoundLabel";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import {
  FFA_STAGE_TYPES,
  GROUP_STAGE_TYPES,
  projectedRoundRobinRounds
} from "@/lib/bracket/projection";
import { stageRoundShape } from "@/lib/bracket/view";
import {
  roundBestOf,
  stageRoundOptions,
  stageThirdPlaceRound,
  type PickBanScopeEncounter
} from "@/lib/tournament/pick-ban-config";
import type { PlanScope } from "@/lib/tournament/pre-game-plan";
import adminService from "@/services/admin.service";
import encounterService from "@/services/encounter.service";
import type { PickBanRound, Stage } from "@/types/tournament.types";

export interface StageRounds {
  stage: Stage;
  /** In playing order; empty until the bracket exists or its teams say how long it will be. */
  rounds: PickBanRound[];
}

export interface TournamentRounds {
  /** The stages played as duels, in order. */
  stages: StageRounds[];
  rounds: PickBanRound[];
  lobbyStageIds: number[];
  /** What the bracket calls a round: "Semifinal", "Third place". */
  roundName: (scope: PlanScope) => string;
  /** The stage alone, or the round, with its stage when there are several. */
  scopeName: (scope: PlanScope) => string;
  loading: boolean;
  /** Why the server could not say what rounds some stage will have; null when it could. */
  error: Error | null;
  retry: () => void;
}

const isSwiss = (stage: Stage) =>
  stage.stage_type === "swiss" || stage.stage_type === "individual_swiss";
const isLobby = (stage: Stage) => FFA_STAGE_TYPES.includes(stage.stage_type);

const duelStages = (stages: readonly Stage[]) =>
  stages
    .filter((stage) => !isLobby(stage))
    .sort((left, right) => left.order - right.order || left.id - right.id);

/** `rounds` and the first `count` ones. */
const withFirst = (rounds: readonly number[], count: number) => [
  ...new Set([...rounds, ...Array.from({ length: Math.max(0, count) }, (_, index) => index + 1)])
];

/**
 * The rounds a stage is known to play without asking the server: the generated ones and those still to come. A Swiss,
 * generated one round at a time, is as long as it is configured for. A round robin's length follows from its teams, and
 * so does that of a Swiss with enough rounds for everyone to meet everyone, unless its thresholds take teams out on the
 * way. An elimination bracket that is not generated yet has none: its numbering depends on the team count, so the
 * server predicts it.
 */
function knownRounds(stage: Stage, encounters: PickBanScopeEncounter[] | undefined): number[] {
  const generated = stageRoundOptions(stage.id, encounters);
  if (!GROUP_STAGE_TYPES.includes(stage.stage_type) && !isSwiss(stage)) return generated;
  if (stage.stage_type === "round_robin" && generated.length > 0) {
    // Its groups are generated whole, so only one added since has any round to come.
    const matches = (encounters ?? []).filter((encounter) => encounter.stage_id === stage.id);
    const added = stage.items.filter((item) =>
      matches.every(({ stage_item_id: group }) => group != null && group !== item.id)
    );
    return withFirst(generated, projectedRoundRobinRounds({ ...stage, items: added }));
  }
  const circle = projectedRoundRobinRounds(stage);
  const isCircle =
    stage.stage_type === "round_robin" ||
    (stage.stage_type === "swiss" &&
      stage.swiss_qualify_wins == null &&
      stage.swiss_eliminate_losses == null &&
      stage.max_rounds >= circle);
  return withFirst(generated, circle > 0 && isCircle ? circle : Math.floor(stage.max_rounds));
}

/** The upper bracket, then the lower one (negative numbers), each from its first round. */
const inPlayingOrder = (rounds: readonly number[]) =>
  [...rounds].sort(
    (left, right) => Number(left < 0) - Number(right < 0) || Math.abs(left) - Math.abs(right)
  );

/** A stage's rounds in playing order with their series lengths; the third-place match comes before its round. */
function stageRounds(
  stage: Stage,
  numbers: readonly number[],
  encounters: PickBanScopeEncounter[] | undefined
): PickBanRound[] {
  const plannedRounds = inPlayingOrder(numbers);
  const bronze = stageThirdPlaceRound(stage, plannedRounds, encounters);
  const roundOf = (round: number, thirdPlace: boolean): PickBanRound => ({
    stage_id: stage.id,
    round,
    third_place: thirdPlace,
    best_of: roundBestOf(stage, round, encounters, { thirdPlace, plannedRounds })
  });
  return plannedRounds.flatMap((round) => [
    ...(round === bronze ? [roundOf(round, true)] : []),
    roundOf(round, false)
  ]);
}

/** Another tournament's duel stages and rounds, read once: what a copy of its rules is matched by. */
export async function fetchTournamentRounds(tournamentId: number) {
  const [stages, { results: encounters }] = await Promise.all([
    adminService.getStages(tournamentId),
    encounterService.getAll(1, "", tournamentId, -1)
  ]);
  const duels = duelStages(stages);
  const rounds = await Promise.all(
    duels.map(async (stage) => {
      const known = knownRounds(stage, encounters);
      const numbers = known.length > 0 ? known : await adminService.getStagePlannedRounds(stage.id);
      return stageRounds(stage, numbers, encounters);
    })
  );
  return {
    stageIds: duels.map((stage) => stage.id),
    rounds: rounds.flat(),
    lobbyStageIds: stages.filter(isLobby).map((stage) => stage.id)
  };
}

/** Every duel round of the tournament with its series length: the rows of the map table and what a rule can apply to. */
export function useTournamentRounds(
  stages: Stage[] | undefined,
  encounters: PickBanScopeEncounter[] | undefined
): TournamentRounds {
  const roundLabel = useBracketRoundLabel();
  const t = useTranslations("bracket");

  const duels = useMemo(() => duelStages(stages ?? []), [stages]);
  const known = useMemo(
    () => duels.map((stage) => knownRounds(stage, encounters)),
    [duels, encounters]
  );
  const predicted = useQueries({
    queries: duels.map((stage, index) => ({
      // Keyed on the whole stage, as its editor keys it: a new format or team count is a new prediction.
      queryKey: adminQueryKeys.stagePlannedRounds(stage.id, stage),
      queryFn: () => adminService.getStagePlannedRounds(stage.id),
      enabled: known[index].length === 0
    })),
    combine: (results) => ({
      // One string, so the memo below survives renders whose predictions did not change.
      signature: JSON.stringify(results.map((result) => result.data ?? [])),
      loading: results.some((result) => result.isLoading),
      error: results.find((result) => result.isLoadingError)?.error ?? null,
      retry: () =>
        results.filter((result) => result.isLoadingError).forEach((result) => void result.refetch())
    })
  });

  const byStage = useMemo(() => {
    const predictions: number[][] = JSON.parse(predicted.signature);
    return duels.map((stage, index): StageRounds => ({
      stage,
      rounds: stageRounds(
        stage,
        known[index].length > 0 ? known[index] : predictions[index],
        encounters
      )
    }));
  }, [duels, known, encounters, predicted.signature]);

  const layout = useMemo(() => {
    const rounds = byStage.flatMap((one) => one.rounds);
    const shapes = new Map(
      byStage.map(({ stage, rounds: own }) => [
        stage.id,
        stageRoundShape(
          stage.id,
          stage.stage_type,
          own.filter((round) => !round.third_place).map((round) => round.round),
          encounters
        )
      ])
    );
    const roundName = ({ stageId, round, thirdPlace }: PlanScope) => {
      const shape = shapes.get(stageId ?? 0);
      if (thirdPlace) return t("thirdPlace");
      return round == null || shape == null ? "" : roundLabel(round, shape);
    };
    return {
      stages: byStage,
      rounds,
      lobbyStageIds: (stages ?? []).filter(isLobby).map((stage) => stage.id),
      roundName,
      scopeName: (scope: PlanScope) => {
        const stage = byStage.find((one) => one.stage.id === scope.stageId)?.stage.name ?? "";
        if (scope.round == null) return stage;
        return byStage.length > 1 ? `${stage}, ${roundName(scope)}` : roundName(scope);
      }
    };
  }, [byStage, stages, encounters, roundLabel, t]);
  return {
    ...layout,
    loading: predicted.loading,
    error: predicted.error,
    retry: predicted.retry
  };
}
