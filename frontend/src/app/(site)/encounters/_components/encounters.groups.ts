import { isEliminationStageType } from "@/app/(site)/tournaments/[slug]/_views/tournamentMatches.model";
import type { Encounter } from "@/types/encounter.types";
import type { Tournament } from "@/types/tournament.types";

export interface EncounterRound {
  key: string;
  rows: Encounter[];
}

export interface TournamentEncounters {
  tournament: Tournament;
  rounds: EncounterRound[];
}

/**
 * A page of encounters by tournament, then by round, both in the order the list first names them. A group stage's
 * groups are rounds of their own; a third-place match shares its round's number with the final but not its card.
 */
export function groupEncounters(encounters: readonly Encounter[]): TournamentEncounters[] {
  const tournaments = new Map<number, { tournament: Tournament; rounds: Map<string, Encounter[]> }>();
  for (const encounter of encounters) {
    const { tournament } = encounter;
    if (!tournament) continue; // Every list grouped here asks for it.
    const entry = tournaments.get(encounter.tournament_id) ?? { tournament, rounds: new Map() };
    tournaments.set(encounter.tournament_id, entry);
    const item = isEliminationStageType(encounter.stage?.stage_type) ? null : encounter.stage_item_id;
    const key = [encounter.stage_id, item, encounter.round, encounter.is_third_place ? "bronze" : ""].join(":");
    const rows = entry.rounds.get(key);
    if (rows) rows.push(encounter);
    else entry.rounds.set(key, [encounter]);
  }
  return [...tournaments.values()].map(({ tournament, rounds }) => ({
    tournament,
    rounds: [...rounds].map(([key, rows]) => ({ key, rows }))
  }));
}
