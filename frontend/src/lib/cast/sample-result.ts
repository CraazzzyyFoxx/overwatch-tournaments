import type { CastStat } from "@/disciplines/types";
import type { CastData } from "@/hooks/cast/useCastData";
import type { CastTranslator } from "@/lib/cast/placeholders";
import { resultPlayers, type CastResult } from "@/lib/cast/result";
import type { CastSide } from "@/types/cast.types";

/** A tank, two damage and two support players a side. */
const PLAYED: Record<CastSide, Partial<Record<CastStat, number>>[]> = {
  a: [
    { eliminations: 11, deaths: 7, damage: 11_711 },
    { eliminations: 10, deaths: 6, damage: 8_024 },
    { eliminations: 10, deaths: 11, damage: 6_123 },
    { eliminations: 6, deaths: 7, damage: 2_509, healing: 3_725 },
    { eliminations: 3, deaths: 5, damage: 1_460, healing: 6_579 }
  ],
  b: [
    { eliminations: 20, deaths: 7, damage: 7_036 },
    { eliminations: 21, deaths: 5, damage: 13_366 },
    { eliminations: 21, deaths: 5, damage: 8_646 },
    { eliminations: 28, deaths: 0, damage: 6_593, healing: 8_452 },
    { eliminations: 9, deaths: 4, damage: 5_050, healing: 7_907 }
  ]
};
/** The support with 28 eliminations. */
const BEST = { side: "b", index: 3 };

/** How the last played map of the sample series ended. */
export function sampleResult(match: NonNullable<CastData["match"]>, t: CastTranslator): CastResult | null {
  const game = match.games.findLast(({ state }) => state === "done");
  if (!game) return null;
  const players = (["a", "b"] as const).flatMap((side) =>
    match.teams[side].players.map((player, index) => ({
      id: player.id,
      encounterTeamId: match.teams[side].id,
      name: player.name,
      heroUrl: player.heroUrls.at(0) ?? null,
      best: side === BEST.side && index === BEST.index,
      told: ["eliminations", "deaths", "healing"] satisfies CastStat[],
      values: PLAYED[side][index]
    }))
  );
  return {
    kind: "map",
    game,
    winner: game.winner,
    score: game.score,
    ...resultPlayers({ columns: Object.keys(PLAYED.b[BEST.index]) as CastStat[], players }, match.teams, t)
  };
}
