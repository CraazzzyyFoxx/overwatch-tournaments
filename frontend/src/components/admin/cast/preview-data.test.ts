import { describe, expect, it } from "vitest";

import type { CastData } from "@/hooks/cast/useCastData";
import type { CastDraftPick } from "@/lib/cast/draft";
import type { CastResult } from "@/lib/cast/result";
import type { CastGame } from "@/lib/cast/series";
import { finished, inPhase } from "./preview-data";

const game = (position: number, winner: "a" | "b" | null) =>
  ({
    position,
    winner,
    state: winner ? "done" : "current",
    score: winner && { a: winner === "a" ? 2 : 0, b: winner === "b" ? 2 : 0 }
  }) as CastGame;
const stats: CastResult["stats"] = { columns: [], rows: { a: [], b: [] } };
const mvp: CastResult["mvp"] = { name: "Vesper", side: "b", heroUrl: null, lines: [] };
const last = game(2, "b");

/** One map each, the third being played; the second had a log. */
const playing = {
  match: {
    bestOf: 3,
    score: { a: 1, b: 1 },
    games: [game(1, "a"), last, game(3, null)],
    turn: { side: "a" },
    actions: { a: "bans", b: null }
  },
  result: { kind: "map", game: last, winner: "b", score: last.score, mvp, stats }
} as unknown as CastData;
const over = {
  ...playing,
  result: { ...playing.result!, kind: "series", winner: "a", score: { a: 2, b: 1 } }
} as CastData;

describe("what the results scene is previewed with", () => {
  it("tells of the last map of a match that is over, with its own winner and score", () => {
    expect(inPhase(over, "map")!.result).toMatchObject({
      kind: "map",
      winner: "b",
      score: { b: 2 },
      mvp
    });
    expect(inPhase(over, "mapOnly")!.result).toMatchObject({ kind: "map", mvp: null, stats: null });
    expect(inPhase(over, "champion")!.result).toMatchObject({ kind: "champion", winner: "a" });
  });

  it("makes nothing up about a real match", () => {
    expect(inPhase(playing, "series")).toBeNull();
    expect(inPhase(playing, "champion")).toBeNull();
    const unread = { ...playing, result: { ...playing.result!, mvp: null, stats: null } };
    expect(inPhase(unread, "map")).toBeNull();
    expect(inPhase({ ...playing, result: null }, "mapOnly")).toBeNull();
  });

  it("plays the example to its end: score, maps and result agree", () => {
    const { match, result } = inPhase(finished(playing), "series")!;
    expect(match!.score).toEqual({ a: 1, b: 2 });
    expect(match!.games.map(({ state, winner }) => `${state} ${winner}`)).toEqual([
      "done a",
      "done b",
      "done b"
    ]);
    expect(match!.turn).toBeNull();
    expect(result).toMatchObject({ kind: "series", winner: "b", score: { a: 1, b: 2 } });
  });
});

describe("what the draft scene is previewed with", () => {
  const made = [7, 6].map((number) => ({ number, team: "Comet" }) as CastDraftPick);
  const draft = {
    status: "picking",
    round: 1,
    pick: 8,
    picks: 20,
    turn: { team: "Nova", deadline: "2026-01-01T00:00:00Z" },
    made
  };
  const drafting = { ...playing, draft } as CastData;

  it("shows a draft before its first pick and after its last one", () => {
    expect(inPhase(drafting, "pick")!.draft).toBe(draft);
    expect(inPhase(drafting, "waiting")!.draft).toMatchObject({
      status: "waiting",
      pick: 1,
      turn: { team: "Nova", deadline: null },
      made: []
    });
    const done = inPhase(drafting, "done")!.draft!;
    expect(done).toMatchObject({ status: "done", pick: 20, turn: null });
    expect(done.made.map(({ number }) => number)).toEqual([20, 19]);
  });

  it("has no pick to show once a draft is over, and nothing without one", () => {
    const done = {
      ...drafting,
      draft: { ...drafting.draft!, status: "done" as const, turn: null }
    };
    expect(inPhase(done, "pick")).toBeNull();
    expect(inPhase(done, "done")).toBe(done);
    expect(inPhase({ ...drafting, draft: null }, "waiting")).toBeNull();
  });
});
