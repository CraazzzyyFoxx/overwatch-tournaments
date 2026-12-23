import type { CatalogEntityRead } from "@/types/catalog.types";
import type { MatchEvent } from "@/types/killfeed.types";

/** The module's event types: one kill observation, and the non-kill marks worth a row in the timeline. */
const KILL = "kill";
const MARKS: readonly string[] = ["ultimate_start", "ultimate_end", "mercy_rez"];

/** A kill: `fight`, `ability`, `damage` and the flags are the Overwatch event's own `data`. */
export interface TimelineKill {
  time: number;
  /** The segment (round) the kill belongs to; 0 is the lead-up before the first round marker. */
  round: number;
  fight: number | null;
  ability: string | null;
  damage: number | null;
  is_critical_hit: boolean | null;
  is_environmental: boolean | null;
  killer_member_id: number | null;
  /** `encounter_team_id` of the killer's participation. */
  killer_team_id: number | null;
  killer_entity: CatalogEntityRead | null;
  victim_member_id: number | null;
  victim_team_id: number | null;
  victim_entity: CatalogEntityRead | null;
}

/** An ultimate cast / resurrect. */
export interface TimelineMark {
  time: number;
  round: number;
  /** "ultimate_start" | "ultimate_end" | "mercy_rez" */
  name: string;
  member_id: number | null;
  team_id: number | null;
  entity: CatalogEntityRead | null;
  related_member_id: number | null;
  related_team_id: number | null;
}

/** A capture, the payload's way, or a round's end: written only for a log without kills. */
export interface TimelineObjective {
  time: number;
  round: number;
  kind: "objective_captured" | "payload_progress" | "round_end";
  /** `encounter_team_id` of whose numbers come first; `null` where the log does not say who captured. */
  team_id: number | null;
  /** "point" | "checkpoint" | "destination" */
  objective: string | null;
  number: number | null;
  /** Percent: of the route for a payload, of the hold for a control point. */
  progress: number | null;
  opponent_progress: number | null;
  /** The match score once the round is over. */
  score: number | null;
  opponent_score: number | null;
}

const num = (value: unknown): number | null => (typeof value === "number" ? value : null);
const flag = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);

/**
 * Split a native event timeline into kills and marks, in the order served (`segment`, `t`, `id`). Event types the
 * module does not draw are dropped; an entity the event names but `entities` lacks reads as no character.
 */
export function readTimeline(
  events: readonly MatchEvent[],
  entities: readonly CatalogEntityRead[]
): { kills: TimelineKill[]; marks: TimelineMark[] } {
  const entityById = new Map(entities.map((entity) => [entity.id, entity]));
  const entity = (id: number | null) => (id == null ? null : (entityById.get(id) ?? null));
  const kills: TimelineKill[] = [];
  const marks: TimelineMark[] = [];
  for (const event of events) {
    if (event.type === KILL) {
      const data = event.data ?? {};
      kills.push({
        time: event.t,
        round: event.segment,
        fight: num(data.fight),
        ability: typeof data.ability === "string" ? data.ability : null,
        damage: num(data.damage),
        is_critical_hit: flag(data.is_critical_hit),
        is_environmental: flag(data.is_environmental),
        killer_member_id: event.actor_member_id,
        killer_team_id: event.actor_team_id,
        killer_entity: entity(event.entity_id),
        victim_member_id: event.target_member_id,
        victim_team_id: event.target_team_id,
        victim_entity: entity(event.related_entity_id)
      });
    } else if (MARKS.includes(event.type)) {
      marks.push({
        time: event.t,
        round: event.segment,
        name: event.type,
        member_id: event.actor_member_id,
        team_id: event.actor_team_id,
        entity: entity(event.entity_id),
        related_member_id: event.target_member_id,
        related_team_id: event.target_team_id
      });
    }
  }
  return { kills, marks };
}

/**
 * The round a timeline row belongs to. The feed's segment 0 is the lead-up before the first round marker, not a
 * whole-match aggregate: it folds into round 1 so no phantom round is drawn.
 */
export const timelineRound = (segment: number): number => Math.max(segment, 1);

const OBJECTIVES: readonly string[] = ["objective_captured", "payload_progress", "round_end"];

/**
 * The objective events in the order served. The payload is logged every tenth of the route; only how far a round got
 * past its last capture says something the captures do not.
 */
export function readObjectives(events: readonly MatchEvent[]): TimelineObjective[] {
  const rows = events
    .filter((event) => OBJECTIVES.includes(event.type))
    .map((event) => {
      const data = event.data ?? {};
      return {
        time: event.t,
        round: event.segment,
        kind: event.type as TimelineObjective["kind"],
        team_id: event.actor_team_id,
        objective: typeof data.objective === "string" ? data.objective : null,
        number: num(data.number),
        progress: num(data.progress),
        opponent_progress: num(data.opponent_progress),
        score: num(data.score),
        opponent_score: num(data.opponent_score)
      };
    });
  const lastOf = new Map<number, number>();
  rows.forEach((row, index) => {
    if (row.kind !== "round_end") lastOf.set(row.round, index);
  });
  return rows.filter((row, index) => row.kind !== "payload_progress" || lastOf.get(row.round) === index);
}

export type TimelineSide = "home" | "away";

/** One fight: the kills sharing a fight id, numbered 1..K inside its round by when it started. */
export interface TimelineFight {
  round: number;
  /** The feed's match-wide fight id. */
  id: number;
  /** 1-based position among the round's fights. */
  no: number;
  kills: TimelineKill[];
  from: number;
  to: number;
  /** Kills per side; both `null` once a kill's side is unknown (an unknown killer is never anyone's). */
  home: number | null;
  away: number | null;
  /** The side of the fight's first kill. */
  first: TimelineSide | null;
  /** More kills wins; a tie or an unknown tally has no winner. */
  winner: TimelineSide | null;
}

/**
 * The fights of a duel's kills (`kills` in feed order). A kill without a fight id belongs to no fight — it is
 * never fight zero. The timeline and the breakdown both read fights from here, so "Fight 3" is the same fight on
 * both tabs.
 */
export function readFights(kills: readonly TimelineKill[], homeId: number, awayId: number): TimelineFight[] {
  const sideOf = (teamId: number | null): TimelineSide | null =>
    teamId === homeId ? "home" : teamId === awayId ? "away" : null;
  const byId = new Map<number, TimelineKill[]>();
  for (const kill of kills) {
    if (kill.fight == null) continue;
    byId.set(kill.fight, [...(byId.get(kill.fight) ?? []), kill]);
  }
  const fights: TimelineFight[] = [...byId.entries()].map(([id, list]) => {
    const sorted = [...list].sort((a, b) => a.time - b.time);
    const sides = sorted.map((kill) => sideOf(kill.killer_team_id));
    const known = sides.every((side) => side != null);
    const home = known ? sides.filter((side) => side === "home").length : null;
    const away = known ? sides.filter((side) => side === "away").length : null;
    return {
      round: timelineRound(sorted[0].round),
      id,
      no: 0,
      kills: sorted,
      from: sorted[0].time,
      to: sorted[sorted.length - 1].time,
      home,
      away,
      first: sides[0] ?? null,
      winner: home == null || away == null || home === away ? null : home > away ? "home" : "away"
    };
  });
  fights.sort((a, b) => a.round - b.round || a.from - b.from);
  const counters = new Map<number, number>();
  for (const fight of fights) {
    fight.no = (counters.get(fight.round) ?? 0) + 1;
    counters.set(fight.round, fight.no);
  }
  return fights;
}
