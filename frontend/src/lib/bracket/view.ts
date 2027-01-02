import type { BracketRoundShape } from "@/lib/bracket/round-name";
import { isEncounterCompleted } from "@/lib/encounter/status";
import type { StageBracketPreviewMatch } from "@/types/admin.types";
import type { Duel } from "@/lib/encounter/seats";
import type { EncounterSlotSource } from "@/types/encounter.types";
import type { Team } from "@/types/team.types";
import type { EncounterResultStatus, StageType } from "@/types/tournament.types";

/**
 * What the bracket needs from a match — every field the layout, the helpers and
 * the card read, and nothing else.
 *
 * `Encounter` satisfies it structurally, and so does a match that has no
 * encounter row yet: the admin bracket preview and the public bracket of a
 * stage with no matches draw the generator's own skeleton (`bracket-preview`)
 * through the same view, so what is shown is the shape that will be generated.
 */
interface BracketSeat {
  slot: number;
  team_id?: number | null;
  name: string;
  /** The standing inside the match: wins under a series. */
  score: number;
  placement?: number | null;
  /** The source team, when the read expanded it (logos and links). */
  team?: Team | null;
}

export interface BracketMatch {
  id: number;
  name?: string | null;
  round: number;
  is_third_place?: boolean;
  status: string;
  best_of?: number | null;
  slot_count?: number;
  /** The live seats, in slot order; an empty seat is absent. */
  teams: BracketSeat[];
  /** Only read by the interactive footer, which a preview does not render. */
  tournament_id?: number | null;
  result_status?: EncounterResultStatus | null;
  scheduled_at?: Date | string | null;
  started_at?: Date | string | null;
  ended_at?: Date | string | null;
  /** The server's reading of "in play"; absent on a generator preview, which never is. */
  is_live?: boolean;
  stage_item_id?: number | null;
  challonge_id?: number | null;
  /** Empty on a bracket whose advancement edges were never recorded. */
  sources?: EncounterSlotSource[];
}

/**
 * The generator's skeleton as the bracket view reads it.
 *
 * `local_id` becomes the match id, and each source edge points at another row's
 * `local_id`, so the view's own slot hints ("W M3") come out of the real
 * advancement edges rather than a shape guessed from round numbers.
 */
export function previewToBracketMatches(
  rows: StageBracketPreviewMatch[],
  teamById: Map<number, Team>
): BracketMatch[] {
  return rows.map((row) => ({
    id: row.local_id,
    name: row.name,
    round: row.round,
    is_third_place: row.is_third_place,
    status: "open",
    best_of: row.best_of,
    slot_count: row.slot_count,
    teams: row.team_ids.flatMap((teamId, index) => {
      const team = teamId == null ? null : (teamById.get(teamId) ?? null);
      return team == null ? [] : [{ slot: index + 1, team_id: team.id, name: team.name, score: 0, team }];
    }),
    sources: row.sources.map((source) => ({
      encounter_id: source.local_id,
      source_position: source.source_position,
      slot: source.slot
    }))
  }));
}

export interface RoundGroup {
  round: number;
  matches: BracketMatch[];
}

/** Where each seat of a duel's team will come from, as "W M3" / "L M7". */
export type SlotHint = Duel<string | null>;

/** First place reads as the winner, second as the loser; a bracket match is a duel. */
export function sourceLabel(position: number): string {
  if (position === 1) return "W";
  if (position === 2) return "L";
  return `#${position}`;
}

function sortMatches(matches: BracketMatch[]) {
  return [...matches].sort((left, right) => left.id - right.id);
}

export function buildRoundGroups(matches: BracketMatch[]): RoundGroup[] {
  const groups = new Map<number, BracketMatch[]>();

  for (const match of matches) {
    const existing = groups.get(match.round) ?? [];
    existing.push(match);
    groups.set(match.round, existing);
  }

  return [...groups.entries()]
    .sort((left, right) => Math.abs(left[0]) - Math.abs(right[0]))
    .map(([round, roundMatches]) => ({
      round,
      matches: sortMatches(roundMatches)
    }));
}

export function getRoundSectionMatchCapacity(rounds: RoundGroup[]): number {
  return Math.max(1, ...rounds.map((group) => group.matches.length));
}

export function computeMatchNumbers(
  upperRounds: RoundGroup[],
  lowerRounds: RoundGroup[],
  finalRounds: RoundGroup[]
): Map<number, number> {
  const numbers = new Map<number, number>();
  let counter = 1;
  for (const group of upperRounds) {
    for (const match of group.matches) {
      numbers.set(match.id, counter++);
    }
  }
  for (const group of lowerRounds) {
    for (const match of group.matches) {
      numbers.set(match.id, counter++);
    }
  }
  for (const group of finalRounds) {
    for (const match of group.matches) {
      numbers.set(match.id, counter++);
    }
  }
  return numbers;
}

/**
 * The signed rounds a bracket's Grand Final (and its reset) occupy — empty for
 * anything that has none.
 *
 * This is the fallback for a bracket that records no advancement edges (older
 * brackets and Challonge imports): ``matchesPerRound`` tells the Grand Final
 * apart from its reset the way the bracket itself does — both are trailing
 * single-match rounds, so the last `trailing - 1` of them are finals and the
 * one before is the upper-bracket final. It misreads a bracket whose upper
 * half starts with three teams, where the UB Final is a trailing single-match
 * round too; `getDoubleEliminationFinalRounds` reads the edges instead when
 * there are any. Without ``matchesPerRound`` — a bracket predicted before it
 * exists, which never carries a reset (`placeholder_bracket` omits it) — the
 * highest positive round is the Grand Final.
 */
function getFinalRounds(
  isDoubleElimination: boolean,
  rounds: number[],
  matchesPerRound?: Map<number, number>
): number[] {
  if (!isDoubleElimination) return [];

  const positive = rounds.filter((round) => round > 0).sort((left, right) => left - right);
  if (positive.length === 0) return [];
  if (!matchesPerRound) return positive.slice(-1);

  let trailingSingleMatchRounds = 0;
  for (let index = positive.length - 1; index >= 0; index -= 1) {
    if ((matchesPerRound.get(positive[index]) ?? 0) !== 1) break;
    trailingSingleMatchRounds += 1;
  }

  return positive.slice(-Math.max(1, trailingSingleMatchRounds - 1));
}

export function getDoubleEliminationFinalRounds(encounters: BracketMatch[]): Set<number> {
  if (encounters.some((match) => (match.sources ?? []).length > 0)) {
    const byId = new Map(encounters.map((match) => [match.id, match]));
    // The grand final is where the lower bracket's winner comes back up; the
    // reset is the match both of whose teams come from that grand final.
    const grandFinal = encounters.find(
      (match) =>
        match.round > 0 &&
        (match.sources ?? []).some(
          (source) => source.source_position === 1 && (byId.get(source.encounter_id)?.round ?? 0) < 0
        )
    );
    if (grandFinal) {
      const finals = new Set([grandFinal.round]);
      for (const match of encounters) {
        const sources = match.sources ?? [];
        if (
          sources.length === 2 &&
          sources.every((source) => source.encounter_id === grandFinal.id)
        ) {
          finals.add(match.round);
        }
      }
      return finals;
    }
  }

  const matchesPerRound = new Map<number, number>();
  for (const match of encounters) {
    if (match.is_third_place) continue;
    matchesPerRound.set(match.round, (matchesPerRound.get(match.round) ?? 0) + 1);
  }
  return new Set(getFinalRounds(true, [...matchesPerRound.keys()], matchesPerRound));
}

export interface EliminationRoundOrder {
  /** Rounds in the order the bracket plays them: upper, lower, then the finals. */
  groups: RoundGroup[];
  /** The bracket's own match numbering (M1 … Mn) over the same order. */
  matchNumbers: Map<number, number>;
  /** Signed rounds the Grand Final (and its reset) occupy, ascending. */
  finalRounds: number[];
}

/**
 * An elimination stage's rounds in play order. `buildRoundGroups` interleaves
 * upper and lower rounds by depth (1, -1, 2, -2, …), which is right for laying
 * the two brackets side by side and wrong for anything that reads rounds as a
 * sequence: the lower final (round -4) is played before the grand final
 * (round 3), and no comparison of signed round numbers says so. The match
 * numbering does, so the sequence is the numbering's.
 */
export function orderEliminationRounds(
  encounters: BracketMatch[],
  stageType: StageType | undefined
): EliminationRoundOrder {
  const finals =
    stageType === "double_elimination"
      ? getDoubleEliminationFinalRounds(encounters)
      : new Set<number>();
  const upper = buildRoundGroups(
    encounters.filter((match) => match.round > 0 && !finals.has(match.round))
  );
  const lower = buildRoundGroups(encounters.filter((match) => match.round < 0));
  const finalGroups = buildRoundGroups(
    encounters.filter((match) => match.round > 0 && finals.has(match.round))
  );
  const matchNumbers = computeMatchNumbers(upper, lower, finalGroups);
  const rank = (group: RoundGroup) =>
    Math.max(...group.matches.map((match) => matchNumbers.get(match.id) ?? 0));
  return {
    groups: [...upper, ...lower, ...finalGroups].sort((left, right) => rank(left) - rank(right)),
    matchNumbers,
    finalRounds: [...finals].sort((left, right) => left - right)
  };
}

/**
 * Team id → the encounter with its highest match number. Match numbers follow
 * play order across UB, LB and the finals, so "highest" is "newest": the match
 * the team is playing or waiting to play. A result awaiting confirmation can
 * leave the winner standing in two open matches; this names the newer.
 */
export function computeLatestMatchByTeam(
  encounters: BracketMatch[],
  matchNumbers: Map<number, number>
): Map<number, number> {
  const latest = new Map<number, number>();
  for (const match of encounters) {
    for (const seat of match.teams) {
      const teamId = seat.team_id ?? 0;
      if (teamId <= 0) continue;
      const held = latest.get(teamId);
      if (held === undefined || (matchNumbers.get(held) ?? 0) < (matchNumbers.get(match.id) ?? 0)) {
        latest.set(teamId, match.id);
      }
    }
  }
  return latest;
}

/**
 * Whether an admin may still move a team in or out of this match: nothing has
 * been played, decided or reported. Mirrors the server's `swap-slot` guards so
 * a drop the server would refuse is never offered.
 */
export function isSlotRearrangeable(
  match: Pick<BracketMatch, "status" | "result_status" | "started_at" | "ended_at">
): boolean {
  if (isEncounterCompleted(match)) return false;
  if (match.result_status && match.result_status !== "none") return false;
  return !(match.started_at && !match.ended_at);
}

/**
 * The round a bracket is currently on: the first, in the given play order, that
 * still holds an unsettled match — the last round once everything is played.
 *
 * Both bracket surfaces open here (the phone list selects it, the tree scrolls
 * to it), because round 1 of a running playoff was decided days ago and is the
 * least interesting column on screen. Pass rounds in play order —
 * `orderEliminationRounds().groups`, not raw `buildRoundGroups` — or a lower
 * final reads as "before" a grand final it follows.
 */
export function activeRoundNumber(groups: RoundGroup[]): number | null {
  const inPlay = groups.find((group) => group.matches.some((match) => !isEncounterCompleted(match)));
  return (inPlay ?? groups[groups.length - 1])?.round ?? null;
}

/** The encounter fields `stageRoundShape` reads. */
export interface StageScopedRound {
  stage_id?: number | null;
  round: number;
  is_third_place?: boolean;
}

/**
 * `getFinalRounds` for a screen that offers a stage's rounds as a list — the
 * pick-ban scope picker, the scrim pool copier — rather than laying the bracket
 * out. Counts the matches per round from the stage's encounters when they
 * exist; before that the round list alone decides, which is exact because a
 * predicted bracket never carries a Grand Final Reset.
 */
function stageFinalRounds(
  stageId: number | null,
  stageType: StageType | undefined,
  rounds: number[],
  encounters: StageScopedRound[] | undefined
): number[] {
  if (stageType !== "double_elimination") return [];

  const matchesPerRound = new Map<number, number>();
  for (const encounter of encounters ?? []) {
    if ((encounter.stage_id ?? null) !== stageId || encounter.is_third_place) continue;
    matchesPerRound.set(encounter.round, (matchesPerRound.get(encounter.round) ?? 0) + 1);
  }
  return getFinalRounds(true, rounds, matchesPerRound.size > 0 ? matchesPerRound : undefined);
}

/**
 * What `bracketRoundLabel` needs to name a stage's rounds, for a screen that
 * already holds the round list — the pick-ban scope picker, the scrim pool
 * copier. `encounters` may span the whole tournament; only the stage's own are
 * read.
 */
export function stageRoundShape(
  stageId: number | null,
  stageType: StageType | undefined,
  rounds: number[],
  encounters: StageScopedRound[] | undefined
): BracketRoundShape {
  return {
    rounds,
    finalRounds: stageFinalRounds(stageId, stageType, rounds, encounters),
    singleElimination: stageType === "single_elimination"
  };
}

/** The same, for a screen that holds one bracket's matches: the bracket itself. */
export function bracketRoundShape(
  stageType: StageType | undefined,
  encounters: BracketMatch[]
): BracketRoundShape {
  return {
    rounds: [...new Set(encounters.map((match) => match.round))],
    finalRounds:
      stageType === "double_elimination"
        ? [...getDoubleEliminationFinalRounds(encounters)].sort((left, right) => left - right)
        : [],
    singleElimination: stageType === "single_elimination"
  };
}

/**
 * Where each unresolved slot's team will come from, as "W M3" / "L M7".
 *
 * Reads the bracket's own advancement edges (`Encounter.sources`) when it has
 * them, so the hints are the real topology rather than a shape inferred from
 * round numbers -- an inference that cannot tell a lower bracket seeded straight
 * from the group stage (round 1 holds seeds, so those slots really are TBD) from
 * a standard one (round 1 holds the upper bracket's first losers), and got the
 * former wrong. `inferBracketSlotHints` remains for a bracket generated before
 * the edges were recorded.
 */
export function computeSlotHints(
  upperRounds: RoundGroup[],
  lowerRounds: RoundGroup[],
  finalRounds: RoundGroup[],
  matchNumbers: Map<number, number>,
  isDE: boolean,
  hasBracketConnections: boolean
): Map<number, SlotHint> {
  const groups = [...upperRounds, ...lowerRounds, ...finalRounds];
  const recorded = groups.some((group) => group.matches.some((match) => (match.sources?.length ?? 0) > 0));
  if (recorded) {
    const hints = new Map<number, SlotHint>();
    for (const group of groups) {
      for (const match of group.matches) {
        for (const source of match.sources ?? []) {
          const matchNumber = matchNumbers.get(source.encounter_id);
          if (matchNumber == null) continue;
          const existing = hints.get(match.id) ?? { one: null, two: null };
          hints.set(match.id, {
            ...existing,
            [source.slot === 1 ? "one" : "two"]: `${sourceLabel(source.source_position)} M${matchNumber}`
          });
        }
      }
    }
    return hints;
  }

  return inferBracketSlotHints(
    upperRounds,
    lowerRounds,
    finalRounds,
    matchNumbers,
    isDE,
    hasBracketConnections
  );
}

/**
 * The pre-`sources` fallback: guesses each slot's origin from the standard
 * double-elimination shape. Only correct for a bracket that has that shape, so
 * it is reached only when no encounter carries a recorded edge.
 */
function inferBracketSlotHints(
  upperRounds: RoundGroup[],
  lowerRounds: RoundGroup[],
  finalRounds: RoundGroup[],
  matchNumbers: Map<number, number>,
  isDE: boolean,
  hasBracketConnections: boolean
): Map<number, SlotHint> {
  const hints = new Map<number, SlotHint>();

  function label(match: BracketMatch | undefined, prefix: "W" | "L") {
    if (!match) {
      return null;
    }

    const matchNumber = matchNumbers.get(match.id);
    return matchNumber != null ? `${prefix} M${matchNumber}` : null;
  }

  function setHint(target: BracketMatch, slot: keyof SlotHint, value: string | null) {
    if (!value) {
      return;
    }

    const existing = hints.get(target.id) ?? { one: null, two: null };
    hints.set(target.id, {
      ...existing,
      [slot]: value
    });
  }

  function trackEdges(
    groups: RoundGroup[],
    prefix: "W" | "L",
    mapper: (matchIndex: number, targetCount: number) => number
  ) {
    for (let groupIndex = 0; groupIndex < groups.length - 1; groupIndex += 1) {
      const current = groups[groupIndex].matches;
      const next = groups[groupIndex + 1].matches;
      const feedCount = new Map<number, number>();

      for (let matchIndex = 0; matchIndex < current.length; matchIndex += 1) {
        const targetIndex = mapper(matchIndex, next.length);
        if (targetIndex < 0 || targetIndex >= next.length) {
          continue;
        }

        const target = next[targetIndex];
        const source = current[matchIndex];
        const hintLabel = label(source, prefix);
        if (!hintLabel) {
          continue;
        }

        const count = feedCount.get(targetIndex) ?? 0;
        feedCount.set(targetIndex, count + 1);

        setHint(target, count === 0 ? "one" : "two", hintLabel);
      }
    }
  }

  if (hasBracketConnections) {
    trackEdges(upperRounds, "W", (matchIndex, targetCount) => {
      const targetIndex = Math.floor(matchIndex / 2);
      return targetIndex < targetCount ? targetIndex : -1;
    });
    trackEdges(lowerRounds, "W", (matchIndex, targetCount) => {
      if (targetCount === 0) {
        return -1;
      }
      return Math.min(matchIndex, targetCount - 1);
    });
  }

  if (isDE && upperRounds.length > 0 && lowerRounds.length > 0) {
    const firstLowerRound = lowerRounds[0];
    if (Math.abs(firstLowerRound.round) === 1) {
      firstLowerRound.matches.forEach((target, matchIndex) => {
        setHint(target, "one", label(upperRounds[0].matches[matchIndex * 2], "L"));
        setHint(target, "two", label(upperRounds[0].matches[matchIndex * 2 + 1], "L"));
      });
    }

    for (let upperRoundIndex = 1; upperRoundIndex < upperRounds.length; upperRoundIndex += 1) {
      const targetLowerRound = lowerRounds[upperRoundIndex * 2 - 1];
      if (!targetLowerRound) {
        continue;
      }

      targetLowerRound.matches.forEach((target, matchIndex) => {
        setHint(target, "two", label(upperRounds[upperRoundIndex].matches[matchIndex], "L"));
      });
    }
  }

  if (isDE && finalRounds.length > 0) {
    const grandFinal = finalRounds[0].matches.find((match) => !match.is_third_place);
    if (grandFinal) {
      const upperFinal = upperRounds[upperRounds.length - 1]?.matches[0];
      const lowerFinal = lowerRounds[lowerRounds.length - 1]?.matches[0];
      setHint(grandFinal, "one", upperFinal ? label(upperFinal, "W") : null);
      setHint(grandFinal, "two", lowerFinal ? label(lowerFinal, "W") : null);
    }
  }

  return hints;
}
