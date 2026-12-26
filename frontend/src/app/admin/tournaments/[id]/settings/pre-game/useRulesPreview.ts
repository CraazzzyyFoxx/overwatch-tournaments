"use client";

import { useState } from "react";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useDebounce } from "use-debounce";

import {
  lacksList,
  roundScope,
  rulesAt,
  scopeKey,
  type PreGamePlan
} from "@/lib/tournament/pre-game-plan";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import pickBanService from "@/services/pickBan.service";
import type {
  PickBanConfigUpsertInput,
  PickBanProblem,
  PickBanRound,
  PickBanRulesPreviewInput,
  PickBanTrial,
  PickBanTrialTeam
} from "@/types/tournament.types";

const PREVIEW_DELAY_MS = 250;

export const isAt = (problem: PickBanProblem, round: PickBanRound) =>
  problem.stage_id === round.stage_id &&
  problem.round === round.round &&
  problem.third_place === round.third_place;

export interface RulesPreview {
  /** What stops a round's room from opening; undefined until the server has judged the rules. */
  problems: PickBanProblem[] | undefined;
  /** The round's example, with the series length it was played for; undefined while it is on its way. */
  example: { trial: PickBanTrial | null; round: PickBanRound } | undefined;
  /** Both answer an older draft: the next answer is on its way. */
  stale: boolean;
  /** Why the server could not judge the rules; null when it could. */
  error: Error | null;
  retry: () => void;
  setWinner: (map: number, team: PickBanTrialTeam) => void;
  shuffle: () => void;
}

/** The server's verdict on the draft for every round, and one round's match played out by it. */
export function useRulesPreview({
  tournamentId,
  plan,
  configs,
  rounds,
  round,
  enabled
}: {
  tournamentId: number;
  plan: PreGamePlan;
  configs: PickBanConfigUpsertInput[];
  rounds: PickBanRound[];
  /** The round of the example. */
  round: PickBanRound | null;
  /** There is something to judge. */
  enabled: boolean;
}): RulesPreview {
  const [winners, setWinners] = useState<PickBanTrialTeam[]>([1, 2]);
  const [seed, setSeed] = useState(1);

  const input: PickBanRulesPreviewInput = {
    configs,
    rounds,
    trial: round && { round, winners, seed, moves: null }
  };
  // As text, so an unchanged draft is the same question whichever render asks it.
  const question = JSON.stringify(input);
  const [asked] = useDebounce(question, PREVIEW_DELAY_MS);
  const preview = useQuery({
    queryKey: tournamentQueryKeys.pickBanRulesPreview(tournamentId, asked),
    queryFn: async ({ signal }) => {
      const sent: PickBanRulesPreviewInput = JSON.parse(asked);
      return {
        ...(await pickBanService.previewRules(tournamentId, sent, signal)),
        round: sent.trial?.round
      };
    },
    enabled: enabled && rounds.length > 0,
    placeholderData: keepPreviousData,
    // The same rules and seed always play out the same match.
    staleTime: Infinity,
    retry: false
  });
  const answer = enabled ? preview.data : undefined;

  // The server reads an exception with an empty list as no exception, and would judge the common rules in its place.
  const unlisted = rounds.filter((one) => lacksList(rulesAt(plan, "map", roundScope(one)).rules));
  const problems = answer && [
    ...answer.problems.filter((problem) => !unlisted.some((one) => isAt(problem, one))),
    ...unlisted.map(({ stage_id, round: number, third_place }): PickBanProblem => ({
      code: "maps_short",
      kind: "map",
      stage_id,
      round: number,
      third_place,
      map: null,
      have: 0
    }))
  ];
  let example: RulesPreview["example"];
  if (
    round != null &&
    answer?.round != null &&
    scopeKey(roundScope(answer.round)) === scopeKey(roundScope(round))
  ) {
    example = { trial: unlisted.includes(round) ? null : answer.trial, round: answer.round };
  }

  return {
    problems,
    example,
    stale: answer != null && (preview.isPlaceholderData || asked !== question),
    error: preview.error,
    retry: () => void preview.refetch(),
    setWinner: (map, team) =>
      setWinners((current) =>
        Array.from({ length: Math.max(current.length, map) }, (_, index) =>
          index === map - 1 ? team : (current[index] ?? (index % 2 === 0 ? 1 : 2))
        )
      ),
    shuffle: () => setSeed((current) => current + 1)
  };
}
