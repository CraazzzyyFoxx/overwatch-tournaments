import type {
  Encounter,
  Match,
  MatchParticipant
} from "@/types/encounter.types";
import type { EncounterGame } from "@/types/tournament.types";
import { acceptedScore, seriesMatchesByPosition } from "@/components/pick-ban/pick-ban-model";
import { mapWithModeName } from "@/lib/catalog/mode";
import { duelSeats, duelWinner, seatsBySlot, type Duel, type DuelSlot } from "@/lib/encounter/seats";
import { getEncounterWinner, isEncounterCompleted, isEncounterLive } from "@/lib/encounter/status";

/**
 * Derivations for the encounter (series) detail page.
 *
 * Everything here reads the encounter payload the page already fetches — no
 * extra endpoint knowledge lives in the components. A duel is read by slot:
 * slot 1 is `one`, slot 2 is `two`. A game's own statistics are its
 * discipline module's (`disciplines/<code>/match`).
 */

/**
 * The score the log itself recorded for a participant: its observed whole-match `score` team fact. Absent
 * when the log recorded none — that is missing, not zero, and never the official result's score.
 */
export function observedScore(participant: Pick<MatchParticipant, "team_facts">): number | null {
  return participant.team_facts.score ?? null;
}

/** The log's own score line: each participant's observed score in seat order, an em dash where none was recorded. */
export function scoreLine(participants: readonly Pick<MatchParticipant, "slot" | "team_facts">[]): string {
  return seatsBySlot(participants)
    .map((participant) => observedScore(participant) ?? "—")
    .join(" – ");
}

/**
 * A parsed map's score by the encounter's seats: each seat reads its own participation's observed score, so a
 * log that listed the slot-2 team first still prints a 3–0 for slot 1 as 3–0. `null` when either seat has no
 * observed score (or no participant in this match, e.g. a retired participation played it).
 */
export function encounterSeatScore(
  match: Pick<Match, "participants">,
  encounter: Pick<Encounter, "teams">
): Duel<number> | null {
  const [first, second] = duelSeats(encounter.teams);
  const scoreOf = (seat: { id: number } | null): number | null => {
    const participant = match.participants.find((candidate) => candidate.encounter_team_id === seat?.id);
    return participant ? observedScore(participant) : null;
  };
  const one = scoreOf(first);
  const two = scoreOf(second);
  return one == null || two == null ? null : { one, two };
}

/**
 * One slot of the series: a position the encounter opened a game for, or a
 * placeholder for a map the format allows but that was never needed (a 3–0 in
 * a Bo5 leaves two empty slots).
 *
 * `game` and `match` are two separate contracts for the same position. The
 * game carries the RESULT — what the captains agreed or an admin ruled — and
 * the match is the parsed log, which may exist for a position with no result
 * and may disagree with one. Neither is derived from the other.
 */
export interface SeriesSlot {
  /** 1-based position in the series; `null` for a log nobody could place in it (`looseSlots`). */
  index: number | null;
  /** The encounter's own result for this position, when present. */
  game: EncounterGame | null;
  match: Match | null;
  /** The parsed log's score, in the encounter's seat order. */
  parsedScore: Duel<number> | null;
  winner: DuelSlot | null;
  /** The map being played right now. */
  isLive: boolean;
}

export function buildSeriesSlots(encounter: Encounter): SeriesSlot[] {
  const matches = encounter.matches ?? [];
  const games = encounter.games ?? [];
  // Only proven positions extend the format; unbound history creates no slots.
  const slotCount = Math.max(
    encounter.best_of || 0,
    ...games.map((game) => game.position),
    ...matches.map((match) => match.map_index ?? 0)
  );
  const positions = Array.from({ length: slotCount }, (_, index) => index + 1);

  const gameAt = (position: number) => games.find((game) => game.position === position) ?? null;
  // A pre-game room never reports the index: its series is on the first chosen map without an accepted result.
  const live = isEncounterCompleted(encounter)
    ? null
    : (encounter.current_map_index ??
      (isEncounterLive(encounter)
        ? positions.findIndex((position) => {
            const game = gameAt(position);
            return game?.map_id != null && game.state !== "confirmed";
          })
        : null));
  const byPosition = seriesMatchesByPosition(
    matches,
    positions.map((position) => gameAt(position)?.map_id ?? null)
  );

  return positions.map((position, index) => {
    const game = gameAt(position);
    const accepted = acceptedScore(game, encounter.teams);
    const match = byPosition[index];
    return {
      index: position,
      game,
      match,
      parsedScore: match ? encounterSeatScore(match, encounter) : null,
      // The accepted score decides the position; the parsed log is a separate
      // fact and never overrides it.
      winner: accepted == null ? null : duelWinner(accepted),
      isLive: live != null && live === index
    };
  });
}

/** The number and the name of the map being played; `null` while it is not chosen. */
export function liveMap(slots: readonly SeriesSlot[]): { n: number; map: string } | null {
  const slot = slots.find(({ isLive }) => isLive);
  const map = mapWithModeName(slot?.game?.map ?? slot?.match?.map, slot?.game?.mode ?? slot?.match?.mode);
  return slot?.index == null || map == null ? null : { n: slot.index, map };
}

/** Played: a parsed log or an accepted result. */
export function isPlayed(slot: SeriesSlot, teams: Encounter["teams"]): boolean {
  return slot.match != null || acceptedScore(slot.game, teams) != null;
}

/**
 * Whether an empty slot is a map nobody played, so that the slots can stand for the whole series. It is not while a log
 * without a position may belong there, nor when a finished series recorded none of its maps.
 */
export function slotsTellSeries(encounter: Encounter, slots: SeriesSlot[]): boolean {
  const played = slots.filter((slot) => isPlayed(slot, encounter.teams)).length;
  if (played === slots.length) return played > 0;
  if ((encounter.matches ?? []).some((match) => match.map_index == null)) return false;
  return played > 0 || !isEncounterCompleted(encounter);
}

/**
 * The logs no game of the series is bound to, one slot each, in the order they were played: the game client names a
 * log by its start time. They are maps like any other, only without a number and an accepted score.
 */
export function looseSlots(encounter: Encounter): SeriesSlot[] {
  return (encounter.matches ?? [])
    .filter((match) => match.map_index == null)
    .sort((a, b) => (a.log_name ?? "").localeCompare(b.log_name ?? "", "en", { numeric: true }) || a.id - b.id)
    .map((match) => ({
      index: null,
      game: null,
      match,
      parsedScore: encounterSeatScore(match, encounter),
      winner: null,
      isLive: false
    }));
}

type SeriesOutcome = "win" | "draw" | "unplayed";

export interface SeriesVerdict {
  outcome: SeriesOutcome;
  /** Slot of the winning seat, or null on a draw / an unfinished series. */
  winner: DuelSlot | null;
  loser: DuelSlot | null;
}

/**
 * The series result. Deliberately gated on completion the same way
 * `getEncounterWinner` is: a live 1–0 has a leader, not a winner.
 */
export function getSeriesVerdict(encounter: Encounter): SeriesVerdict {
  if (!isEncounterCompleted(encounter)) {
    return { outcome: "unplayed", winner: null, loser: null };
  }
  const winner = getEncounterWinner(encounter);
  if (winner == null) return { outcome: "draw", winner: null, loser: null };
  return { outcome: "win", winner, loser: winner === 1 ? 2 : 1 };
}

/** Total played time of the series, in seconds. `null` when no map reported one. */
export function getSeriesSeconds(encounter: Encounter): number | null {
  const matches = encounter.matches ?? [];
  let total = 0;
  let any = false;
  for (const match of matches) {
    if (match.duration_s != null && match.duration_s > 0) {
      total += match.duration_s;
      any = true;
    }
  }
  return any ? total : null;
}
