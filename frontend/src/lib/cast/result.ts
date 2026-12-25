import type { CastMapPlayers, CastStat } from "@/disciplines/types";
import type { CastData } from "@/hooks/cast/useCastData";
import { BRACKET_STAGE_TYPES } from "@/lib/bracket/projection";
import type { CastTranslator } from "@/lib/cast/placeholders";
import type { CastGame } from "@/lib/cast/series";
import { encounterSeatScore } from "@/lib/encounter/detail";
import { duelSeats, duelWinner } from "@/lib/encounter/seats";
import { getEncounterWinner, isEncounterCompleted } from "@/lib/encounter/status";
import type { CastSide } from "@/types/cast.types";
import type { Encounter, Match } from "@/types/encounter.types";
import type { StageSummary } from "@/types/tournament.types";

export interface CastStatRow {
  id: number;
  name: string;
  /** The hero the player spent the most of that map on. */
  heroUrl: string | null;
  /** One per column, already written the way people read numbers; "" where there is nothing to say. */
  values: string[];
  /** The best player of the map. */
  best: boolean;
}

export interface CastMvp {
  name: string;
  side: CastSide;
  heroUrl: string | null;
  /** "28 eliminations", "0 deaths": at most three. */
  lines: string[];
}

/** What the “Results” scene is about: the last map played, the whole series once it is over, or the champion. */
export interface CastResult {
  kind: "map" | "series" | "champion";
  /** The last map played; `null` when the series is over and its maps are unknown. */
  game: CastGame | null;
  /** Who won it, the map or the series; `null` on a draw. */
  winner: CastSide | null;
  /** Of the map or of the series; `null` while only the caster has said who won the map. */
  score: Record<CastSide, number> | null;
  /** From the log of `game`; both stay `null` until the site has read it. */
  mvp: CastMvp | null;
  stats: { columns: string[]; rows: Record<CastSide, CastStatRow[]> } | null;
}

export const RESULT_PLACEHOLDERS = ["winner", "result_title", "result_score"] as const;

const leader = ({ a, b }: Record<CastSide, number>): CastSide | null => (a === b ? null : a > b ? "a" : "b");

/**
 * How the last map ended, or the series once nothing of it is left to play, and
 * the parsed log of that map. `null` before the first map is over.
 */
export function castEnding(
  encounter: Pick<Encounter, "status" | "teams" | "matches">,
  { games, score, teams }: Pick<NonNullable<CastData["match"]>, "games" | "score" | "teams">
): (Pick<CastResult, "kind" | "game" | "winner" | "score"> & { log: Match | null }) | null {
  const completed = isEncounterCompleted(encounter);
  const game = games.findLast(({ state }) => state === "done") ?? null;
  if (!game && !completed) return null;
  // By its proven position alone, as the series itself is put together: a series may play one map twice.
  const log = (game && encounter.matches?.find((match) => match.map_index === game.position)) ?? null;
  const [one] = duelSeats(encounter.teams);
  const slots = one?.id === teams.a.id ? ({ 1: "a", 2: "b" } as const) : ({ 1: "b", 2: "a" } as const);

  if (completed || !games.some(({ state }) => state === "current")) {
    const slot = getEncounterWinner(encounter);
    return { kind: "series", game, winner: completed ? slot && slots[slot] : leader(score), score, log };
  }
  // Until the result is official the log may tell the score, unless it contradicts the caster about the winner.
  const logged = game!.marked && log ? encounterSeatScore(log, encounter) : null;
  const slot = logged && duelWinner(logged);
  const agreed = logged && slot && slots[slot] === game!.winner;
  return {
    kind: "map",
    game,
    winner: game!.winner,
    score: agreed ? (slots[1] === "a" ? { a: logged.one, b: logged.two } : { a: logged.two, b: logged.one }) : game!.score,
    log
  };
}

/**
 * Whether winning `match` is winning the tournament: the last round of its last
 * stage, a bracket with nothing left to play but the third place. `matches` are
 * the tournament's; an unread list decides nothing.
 */
export function decidesTournament(
  match: Pick<Encounter, "id" | "stage_id" | "round" | "is_third_place" | "sources" | "teams">,
  winnerId: number,
  stages: readonly Pick<StageSummary, "id" | "order" | "stage_type" | "de_grand_final_type">[],
  matches: readonly Pick<Encounter, "id" | "stage_id" | "round" | "is_third_place" | "status">[]
): boolean {
  const stage = stages.find(({ id }) => id === match.stage_id);
  if (!stage || !BRACKET_STAGE_TYPES.includes(stage.stage_type) || match.is_third_place) return false;
  // A stage beside this one has a winner of its own.
  if (stages.some(({ id, order }) => id !== stage.id && order >= stage.order)) return false;
  if (!matches.some(({ id }) => id === match.id)) return false;
  const left = matches.some(
    (other) =>
      other.stage_id === stage.id &&
      other.id !== match.id &&
      !other.is_third_place &&
      (other.round >= match.round || !isEncounterCompleted(other))
  );
  if (left) return false;
  if (stage.stage_type !== "double_elimination" || stage.de_grand_final_type !== "with_reset") return true;
  // The server adds the second final only once the lower bracket's team has officially won the first.
  const lower = match.sources?.find(
    ({ encounter_id, source_position }) =>
      source_position === 1 && matches.some(({ id, round }) => id === encounter_id && round < 0)
  );
  return lower === undefined || match.teams.find(({ slot }) => slot === lower.slot)?.id !== winnerId;
}

/** The players of a map for the two sides of the screen; `teams` are the participations on it. */
export function resultPlayers(
  { columns, players }: CastMapPlayers,
  teams: Record<CastSide, { id: number }>,
  t: CastTranslator
): Pick<CastResult, "mvp" | "stats"> {
  const best = players.find((player) => player.best);
  const cell = (stat: CastStat, value: number | undefined) => {
    const whole = Math.round(value ?? 0);
    return value === undefined || (stat === "healing" && whole === 0) ? "" : t("result.number", { value: whole });
  };
  const rowsOf = (side: CastSide) =>
    players
      .filter(({ encounterTeamId }) => encounterTeamId === teams[side].id)
      .map(
        (player): CastStatRow => ({
          id: player.id,
          name: player.name,
          heroUrl: player.heroUrl,
          values: columns.map((stat) => cell(stat, player.values[stat])),
          best: player === best
        })
      );
  const rows = { a: rowsOf("a"), b: rowsOf("b") };
  const side = (["a", "b"] as const).find((candidate) => rows[candidate].some((row) => row.best));

  let mvp: CastMvp | null = null;
  if (best && side) {
    const { values } = best;
    const main = (values.healing ?? 0) > (values.damage ?? 0) ? "healing" : "damage";
    const lines = (["eliminations", "deaths", main] as const).flatMap((stat) => {
      const value = values[stat];
      return value === undefined ? [] : t("result.did", { stat, value: Math.round(value) });
    });
    mvp = { name: best.name, side, heroUrl: best.heroUrl, lines };
  }
  return {
    mvp,
    stats:
      rows.a.length + rows.b.length > 0 ? { columns: columns.map((stat) => t(`result.columns.${stat}`)), rows } : null
  };
}

/** The score as it is told about its winner: his number first. */
export const winnerFirst = ({ a, b }: Record<CastSide, number>, winner: CastSide | null) =>
  winner === "b" ? `${b}:${a}` : `${a}:${b}`;

export function resultWords(
  { result, match, tournament }: Pick<CastData, "result" | "match" | "tournament">,
  t: CastTranslator
): Record<(typeof RESULT_PLACEHOLDERS)[number], string> {
  if (!result || !match) return { winner: "", result_title: "", result_score: "" };
  const { kind, game, winner, score } = result;
  const about =
    kind === "map" && game ? [t("map", { number: game.position }), game.mapName] : [t("result.series"), match.round];
  return {
    winner: winner ? match.teams[winner].name : "",
    result_title:
      kind === "champion"
        ? t("result.champion", { tournament: tournament?.name ?? "" }).trim()
        : [...about, winner ? null : t("result.draw")].filter(Boolean).join(", "),
    result_score: score ? winnerFirst(score, winner) : ""
  };
}
