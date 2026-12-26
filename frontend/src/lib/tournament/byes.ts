import type { Standings } from "@/types/tournament.types";

/** Swiss round → the names of the teams that sat it out, in table order. */
export type ByesByRound = ReadonlyMap<number, string[]>;

export function byesByRound(standings: readonly Standings[]): ByesByRound {
  const byes = new Map<number, string[]>();
  for (const { team, bye_rounds: rounds } of standings) {
    if (!team) continue;
    for (const round of rounds ?? []) byes.set(round, [...(byes.get(round) ?? []), team.name]);
  }
  return byes;
}
