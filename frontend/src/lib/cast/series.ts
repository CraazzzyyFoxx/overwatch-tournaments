import {
  acceptedScore,
  appliedItemsByTeam,
  gameAtPosition,
  pickedItemsInOrder,
  seriesMatchesByPosition
} from "@/components/pick-ban/pick-ban-model";
import { encounterSeatScore } from "@/lib/encounter/detail";
import { duelSeats, duelWinner, type Duel } from "@/lib/encounter/seats";
import { isEncounterCompleted } from "@/lib/encounter/status";
import type { CastMark, CastSide } from "@/types/cast.types";
import type { CatalogEntityRead } from "@/types/catalog.types";
import type { Encounter } from "@/types/encounter.types";
import type { PickBanState } from "@/types/tournament.types";

export interface CastHero {
  id: number;
  name: string;
  imageUrl: string | null;
}

/** One map of the series as a viewer sees it: sides of the screen, never slots. */
export interface CastGame {
  /** 1-based, in play order. */
  position: number;
  mapId: number | null;
  mapName: string | null;
  mapUrl: string | null;
  mode: string | null;
  state: "done" | "current" | "planned";
  /** The official score; `null` for a map only the caster marked. */
  score: Record<CastSide, number> | null;
  /** `null` while unplayed, and on a draw. */
  winner: CastSide | null;
  /** The winner is the caster's word: no official result yet. */
  marked: boolean;
  bans: Record<CastSide, CastHero[]>;
}

export interface CastSeriesInput {
  encounter: Pick<Encounter, "best_of" | "status" | "teams" | "games" | "matches">;
  /** The pick/ban rooms; `null` when the match has none or they are not read. */
  mapState: PickBanState | null;
  heroState: PickBanState | null;
  marks: readonly CastMark[];
  swapped: boolean;
  maps: ReadonlyMap<number, CatalogEntityRead>;
  heroes: ReadonlyMap<number, CatalogEntityRead>;
}

const EMPTY_SCORE: Record<CastSide, number> = { a: 0, b: 0 };

/** The encounter's two seats by side of the screen: slot 1 is left until the caster swaps them. */
export function castSeats<T extends { slot: number }>(
  teams: readonly T[],
  swapped: boolean
): Record<CastSide, T | null> {
  const [one, two] = duelSeats(teams);
  return swapped ? { a: two, b: one } : { a: one, b: two };
}

/**
 * `match` with the result `other` has of it, when `other` is the later read. The match on air is read twice, by itself
 * and with its bracket: a slow read must not bring back a result that has since been decided, corrected or reopened.
 */
export function withLatestResult(match: Encounter, other: Encounter | undefined): Encounter {
  if (!other || !(other.result_version > match.result_version)) return match;
  const { status, result_status, result_version, is_live, teams } = other;
  return {
    ...match,
    status,
    result_status,
    result_version,
    is_live,
    teams: match.teams.map((seat) => {
      const { score, placement } = teams.find(({ id }) => id === seat.id) ?? seat;
      return { ...seat, score, placement };
    })
  };
}

export function toCastHero(id: number, heroes: ReadonlyMap<number, CatalogEntityRead>): CastHero | null {
  const hero = heroes.get(id);
  return hero ? { id, name: hero.name, imageUrl: hero.image_path ?? null } : null;
}

/** The map a scene talks about: the one in play, or the last one once the series is over. */
export function shownCastGame(games: readonly CastGame[]): CastGame | null {
  return games.find((game) => game.state === "current") ?? games.findLast((game) => game.state === "done") ?? null;
}

/** Wins that settle a best-of-N; an even series can also just run out of maps. */
export const winsNeeded = (bestOf: number) => Math.floor(bestOf / 2) + 1;

/**
 * The maps of a series and the score to show, out of three voices: the official
 * result, the caster's marks and the pick/ban rooms.
 *
 * An official result of a map always wins over a mark on it, so a mark can stay
 * in the state for ever: it stops counting by itself when the result arrives.
 * A finished series has its official word on everything: no mark counts in it.
 */
export function buildCastSeries({
  encounter,
  mapState,
  heroState,
  marks,
  swapped,
  maps,
  heroes
}: CastSeriesInput): { games: CastGame[]; score: Record<CastSide, number> } {
  const seats = castSeats(encounter.teams, swapped);
  const sided = <T>({ one, two }: Duel<T>): Record<CastSide, T> => (swapped ? { a: two, b: one } : { a: one, b: two });
  const winnerOf = (score: Record<CastSide, number>): CastSide | null => {
    const slot = duelWinner({ one: score.a, two: score.b });
    return slot === null ? null : slot === 1 ? "a" : "b";
  };

  const completed = isEncounterCompleted(encounter);
  const officialGames = encounter.games ?? [];
  const roomGames = mapState?.games ?? [];
  const pickedMaps = mapState ? pickedItemsInOrder(mapState.pool) : [];
  const count = Math.max(
    encounter.best_of || 0,
    ...officialGames.map((game) => game.position),
    ...roomGames.map((game) => game.position)
  );
  const matches = seriesMatchesByPosition(encounter.matches ?? [], Array.from({ length: count }, () => null));

  const rows = Array.from({ length: count }, (_, index) => {
    const position = index + 1;
    const game = officialGames.find((candidate) => candidate.position === position) ?? null;
    const room = gameAtPosition(roomGames, position);
    // Two reads of one result, minutes or milliseconds apart: the later write is the result.
    const latest = room && (!game || room.result_version > game.result_version) ? room : game;
    const match = matches[index];
    // A log is not a result while the series runs. Once it is over, it is all an old series has.
    const accepted =
      acceptedScore(latest, encounter.teams) ??
      (completed && match ? encounterSeatScore(match, encounter) : null);
    const mark = accepted || completed ? null : marks.find((candidate) => candidate.position === position);
    const markedSide = (["a", "b"] as const).find(
      (side) => mark && seats[side]?.team_id === mark.team_id
    );

    const mapId = game?.map_id ?? room?.map_id ?? pickedMaps[index]?.item_id ?? match?.map_id ?? null;
    const map = (mapId === null ? null : maps.get(mapId)) ?? game?.map ?? match?.map ?? null;
    const score = accepted ? sided(accepted) : null;
    return {
      position,
      mapId,
      mapName: map?.name ?? null,
      mapUrl: map?.image_path ?? null,
      mode: game?.mode?.name ?? map?.parent?.name ?? null,
      done: score !== null || markedSide !== undefined,
      score,
      winner: score ? winnerOf(score) : (markedSide ?? null),
      marked: markedSide !== undefined
    };
  });

  const counted = { ...EMPTY_SCORE };
  for (const row of rows) if (row.winner) counted[row.winner] += 1;
  const standing = { a: seats.a?.score ?? 0, b: seats.b?.score ?? 0 };
  // An organizer who keeps only the series score leaves the maps empty: then the standing is the official word.
  const hasMapResults = rows.some((row) => row.score !== null);
  const score = completed
    ? standing
    : hasMapResults
      ? counted
      : { a: Math.max(standing.a, counted.a), b: Math.max(standing.b, counted.b) };

  const over =
    completed || Math.max(score.a, score.b) >= winsNeeded(encounter.best_of) || rows.every((row) => row.done);
  const current = over ? undefined : rows.find((row) => !row.done)?.position;

  const bansOf = (side: CastSide, position: number): CastHero[] => {
    const seat = seats[side];
    if (!seat || !heroState) return [];
    // A room without rounds bans once for the whole series.
    return [position, null]
      .flatMap(
        (round) =>
          appliedItemsByTeam(heroState.sequence, heroState.submissions, { round, action: "ban" })[seat.id] ?? []
      )
      .flatMap((item) => toCastHero(item.item_id, heroes) ?? []);
  };

  return {
    score,
    games: rows
      // Nobody will play what is left of a finished series.
      .filter((row) => row.done || !over)
      .map(({ done, ...row }) => ({
        ...row,
        state: done ? "done" : row.position === current ? "current" : "planned",
        bans: { a: bansOf("a", row.position), b: bansOf("b", row.position) }
      }))
  };
}
