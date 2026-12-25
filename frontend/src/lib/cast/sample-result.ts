import type { CastData } from "@/hooks/cast/useCastData";
import type { CastTranslator } from "@/lib/cast/placeholders";
import { resultPlayers, type CastResult } from "@/lib/cast/result";
import type { CastSide } from "@/types/cast.types";

/** Eliminations, deaths, damage, healing: a tank, two damage and two support players a side. */
const PLAYED: Record<CastSide, [number, number, number, number][]> = {
  a: [
    [11, 7, 11_711, 0],
    [10, 6, 8_024, 0],
    [10, 11, 6_123, 0],
    [6, 7, 2_509, 3_725],
    [3, 5, 1_460, 6_579]
  ],
  b: [
    [20, 7, 7_036, 0],
    [21, 5, 13_366, 0],
    [21, 5, 8_646, 0],
    [28, 0, 6_593, 8_452],
    [9, 4, 5_050, 7_907]
  ]
};
/** The support with 28 eliminations. */
const BEST = { side: "b", index: 3 };

/** How the last played map of the sample series ended. */
export function sampleResult(match: NonNullable<CastData["match"]>, t: CastTranslator): CastResult | null {
  const game = match.games.findLast(({ state }) => state === "done");
  if (!game) return null;
  const players = (["a", "b"] as const).flatMap((side) =>
    match.teams[side].players.map((player, index) => {
      const [eliminations, deaths, damage, healing] = PLAYED[side][index];
      return {
        id: player.id,
        encounterTeamId: match.teams[side].id,
        name: player.name,
        heroUrl: player.heroUrls.at(0) ?? null,
        best: side === BEST.side && index === BEST.index,
        values: { eliminations, deaths, damage, healing }
      };
    })
  );
  return {
    kind: "map",
    game,
    winner: game.winner,
    score: game.score,
    ...resultPlayers({ columns: ["eliminations", "deaths", "damage", "healing"], players }, match.teams, t)
  };
}
