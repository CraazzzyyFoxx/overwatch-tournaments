import { useMemo } from "react";

import { castNeeds, type CastData } from "@/hooks/cast/useCastData";
import type { CastScene } from "@/types/cast.types";

/**
 * What a scene can be previewed with, the first by default. `bracket`: what the
 * broadcast does with the match. `result`: what has ended. `draft`: how far it is.
 */
export const PREVIEW_PHASES = {
  bracket: ["onAir", "next", "none"],
  result: ["map", "mapOnly", "series", "champion"],
  draft: ["pick", "waiting", "done"]
} as const;
export type PhasedScene = keyof typeof PREVIEW_PHASES;
export type PreviewPhase = (typeof PREVIEW_PHASES)[PhasedScene][number];

export const isPhasedScene = (scene: string): scene is PhasedScene => scene in PREVIEW_PHASES;

function withResult(
  data: CastData,
  phase: "map" | "mapOnly" | "series" | "champion"
): CastData | null {
  const { result } = data;
  if (!data.match || !result) return null;
  if (phase === "series" || phase === "champion") {
    if (result.kind === "map" || !result.winner) return null;
    return { ...data, result: { ...result, kind: phase } };
  }
  const { game } = result;
  if (!game || (phase === "map" && !result.stats)) return null;
  // What is on air already has the score its log told.
  const map = result.kind === "map" ? result : { ...result, kind: "map" as const, winner: game.winner, score: game.score };
  return { ...data, result: phase === "map" ? map : { ...map, mvp: null, stats: null } };
}

function withDraft(data: CastData, phase: "pick" | "waiting" | "done"): CastData | null {
  const { draft } = data;
  if (!draft) return null;
  if (draft.status === phase) return data;
  if (phase === "waiting") {
    // Before the start the turn says who picks first.
    const first = draft.turn?.team ?? draft.made.at(-1)?.team;
    const turn = first === undefined ? null : { team: first, deadline: null };
    return { ...data, draft: { ...draft, status: "waiting", round: 1, pick: 1, turn, made: [] } };
  }
  if (draft.made.length === 0) return null;
  if (phase === "pick") return draft.turn ? data : null;
  const made = draft.made.map((pick, index) => ({ ...pick, number: draft.picks - index }));
  return { ...data, draft: { ...draft, status: "done", pick: draft.picks, turn: null, made } };
}

/** What is drawn in this phase; `null` when the match or its tournament has nothing of the kind to show. */
export function inPhase(data: CastData, phase: PreviewPhase): CastData | null {
  switch (phase) {
    case "map":
    case "mapOnly":
    case "series":
    case "champion":
      return withResult(data, phase);
    case "pick":
    case "waiting":
    case "done":
      return withDraft(data, phase);
    default:
      return data;
  }
}

/** The example's series is still being played: here whoever won its last map wins the next one too, and with it the match. */
export function finished(example: CastData): CastData {
  const { match, result } = example;
  if (!match || !result?.winner) return example;
  const { winner } = result;
  const score = { ...match.score, [winner]: match.score[winner] + 1 };
  const games = match.games.map((game) =>
    game.state === "done" ? game : { ...game, state: "done" as const, winner, score: result.score }
  );
  return {
    ...example,
    match: { ...match, score, games, turn: null, actions: { a: null, b: null } },
    result: { ...result, kind: "series", game: games.at(-1) ?? null, score }
  };
}

/** On air a scene reads only what its layers name, and `focus` follows that: here the rest is left out the same way. */
export function useSceneData(scene: CastScene, data: CastData | null): CastData | null {
  const needs = castNeeds(scene);
  const result = needs.includes("result");
  const draft = needs.includes("draft");
  return useMemo(
    () =>
      data && { ...data, result: result ? data.result : null, draft: draft ? data.draft : null },
    [data, result, draft]
  );
}
