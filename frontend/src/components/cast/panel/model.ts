import { bracketRoundShape, buildRoundGroups, orderEliminationRounds } from "@/lib/bracket/view";
import { OBS_LEVEL } from "@/lib/cast/obs";
import type { BracketRoundLabelFormatter } from "@/hooks/useBracketRoundLabel";
import { duelSeats, isLobby, seatTeam } from "@/lib/encounter/seats";
import { isEncounterCompleted, isEncounterLive } from "@/lib/encounter/status";
import type { CastData } from "@/hooks/cast/useCastData";
import type { PregameRoomRow } from "@/types/admin.types";
import type { CastObs, CastSceneKey, CastSide, CastState, CastUpdate } from "@/types/cast.types";
import type { Encounter } from "@/types/encounter.types";
import type { Tournament, TournamentStatus } from "@/types/tournament.types";

// ── access ────────────────────────────────────────────────────────────────

export type PanelAccess = "loading" | "signIn" | "forbidden" | "failed" | "open";

export function panelAccess(
  status: "idle" | "loading" | "authenticated" | "anonymous" | "error",
  mayControl: boolean
): PanelAccess {
  if (status === "idle" || status === "loading") return "loading";
  if (status === "error") return "failed";
  if (status === "anonymous") return "signIn";
  return mayControl ? "open" : "forbidden";
}

// ── tournaments and matches to choose from ────────────────────────────────

const TOURNAMENT_ORDER: Record<TournamentStatus, number> = { live: 0, announcement: 1, completed: 2, archived: 3 };

/** Running tournaments first, then the newest; a hidden one cannot go on air. */
export function selectableTournaments(tournaments: Tournament[]): Tournament[] {
  return tournaments
    .filter((tournament) => !tournament.is_hidden)
    .sort(
      (left, right) =>
        TOURNAMENT_ORDER[left.status] - TOURNAMENT_ORDER[right.status] ||
        new Date(right.start_date).getTime() - new Date(left.start_date).getTime()
    );
}

/** What goes on in a match, as the caster needs to hear it. */
export type MatchStage =
  | { kind: "upcoming" | "waitingBoth" | "ready" | "maps" | "disputed" }
  | { kind: "waiting"; team: string }
  | { kind: "bans" | "playing"; map: number }
  | { kind: "score" | "done"; score: string };

export function matchStage(encounter: Encounter, room: PregameRoomRow | undefined): MatchStage {
  const [one, two] = duelSeats<{ slot: number; score: number }>(room?.teams ?? encounter.teams);
  const score = `${one?.score ?? 0}:${two?.score ?? 0}`;
  if (isEncounterCompleted(encounter) || room?.phase === "done") return { kind: "done", score };
  if (!room) return isEncounterLive(encounter) ? { kind: "score", score } : { kind: "upcoming" };

  const map = room.games.confirmed + 1;
  if (room.phase === "map") return { kind: "maps" };
  if (room.phase === "hero") return { kind: "bans", map: room.hero?.current_round ?? map };
  if (room.phase === "report") return room.games.disputed > 0 ? { kind: "disputed" } : { kind: "playing", map };
  if (room.games.confirmed > 0) return { kind: "score", score };

  const waiting = room.teams.filter((team) => !room.readiness[team.encounter_team_id]);
  if (waiting.length === 0) return { kind: "ready" };
  return waiting.length === 1 ? { kind: "waiting", team: waiting[0].name } : { kind: "waitingBoth" };
}

const STAGE_ORDER: Record<MatchStage["kind"], number> = {
  bans: 0,
  maps: 0,
  playing: 0,
  disputed: 0,
  score: 0,
  ready: 1,
  waiting: 2,
  waitingBoth: 2,
  upcoming: 2,
  done: 3
};

export interface MatchOption {
  id: number;
  /** `null` for a seat nobody has won yet. */
  names: [string | null, string | null];
  /** Tournament team ids of the known seats, in seat order. */
  teamIds: number[];
  /** Its place in the bracket: the lists put what is in play first. */
  order: number;
  /** Both teams are known: the server refuses anything else. */
  selectable: boolean;
  stage: MatchStage;
}

export interface MatchGroup {
  key: string;
  heading: string;
  matches: MatchOption[];
}

/**
 * The tournament's duels by stage and round: rounds with a match in play or
 * ready come first, the rest in the order they are played. Finished ones are
 * apart, the latest first; a match with no known team at all is left out.
 */
export function groupMatches(
  encounters: Encounter[],
  rooms: PregameRoomRow[],
  roundLabel: BracketRoundLabelFormatter
): { open: MatchGroup[]; finished: MatchOption[] } {
  const roomOf = new Map(rooms.map((room) => [room.encounter_id, room]));
  const duels = encounters.filter((encounter) => encounter.slot_count === 2 && !isLobby(encounter));
  const stages = [...new Set(duels.map((encounter) => encounter.stage_id))]
    .map((stageId) => duels.filter((encounter) => encounter.stage_id === stageId))
    .sort(([left], [right]) => (left.stage?.order ?? 0) - (right.stage?.order ?? 0));

  const open: MatchGroup[] = [];
  const finished: MatchOption[] = [];
  let order = 0;
  for (const inStage of stages) {
    const { stage } = inStage[0];
    const byId = new Map(inStage.map((encounter) => [encounter.id, encounter]));
    const shape = bracketRoundShape(stage?.stage_type, inStage);
    // A duel added by hand may have no round: it is in neither bracket, so the bracket's order leaves it out.
    const rounds = [
      ...buildRoundGroups(inStage.filter((encounter) => encounter.round === 0)),
      ...orderEliminationRounds(inStage, stage?.stage_type).groups
    ];
    for (const { round, matches } of rounds) {
      const options = matches
        .map(({ id }) => toOption(byId.get(id)!, roomOf.get(id), order++))
        .filter(({ names }) => names[0] !== null || names[1] !== null);
      finished.push(...options.filter((option) => option.stage.kind === "done"));
      const rest = options.filter((option) => option.stage.kind !== "done").sort(byStageOrder);
      if (rest.length === 0) continue;
      const stageName = stages.length > 1 || round === 0 ? stage?.name : undefined;
      const label = round === 0 && stageName ? null : roundLabel(round, shape);
      open.push({
        key: `${stage?.id}:${round}`,
        heading: [stageName, label].filter(Boolean).join(", "),
        matches: rest
      });
    }
  }
  open.sort((left, right) => byStageOrder(left.matches[0], right.matches[0]));
  return { open, finished: finished.reverse() };
}

const byStageOrder = (left: MatchOption, right: MatchOption) =>
  STAGE_ORDER[left.stage.kind] - STAGE_ORDER[right.stage.kind];

function toOption(encounter: Encounter, room: PregameRoomRow | undefined, order: number): MatchOption {
  const seats = duelSeats(encounter.teams);
  return {
    id: encounter.id,
    names: [seatTeam(seats[0])?.name ?? null, seatTeam(seats[1])?.name ?? null],
    teamIds: seats.flatMap((seat) => seat?.team_id ?? []),
    order,
    selectable: seats.every((seat) => seat?.team_id != null),
    stage: matchStage(encounter, room)
  };
}

/** When the first match nobody has begun is planned: what the clock of “Starting soon” counts to. */
export function plannedStart(encounters: Encounter[]): number | null {
  const times = encounters.flatMap((encounter) =>
    encounter.scheduled_at && !isEncounterCompleted(encounter) && !isEncounterLive(encounter)
      ? new Date(encounter.scheduled_at).getTime()
      : []
  );
  return times.length === 0 ? null : Math.min(...times);
}

// ── the match on air ──────────────────────────────────────────────────────

export type AirMatch = NonNullable<CastData["match"]>;

/** «+1 карта»: the current map goes to the team that stands on this side now; `null` once the series is over. */
export function markFor(match: AirMatch, side: CastSide): CastUpdate["mark"] | null {
  const current = match.games.find((game) => game.state === "current");
  const team_id = match.teams[side].teamId;
  return current && team_id !== null
    ? { encounter_id: match.encounterId, position: current.position, team_id }
    : null;
}

/** Nobody plays this series any more, by the official word or by the marks. */
export const isOver = (match: AirMatch) => !match.games.some((game) => game.state === "current");

/** The last map that still stands on the caster's word alone: what «Отменить» takes back. */
export function lastMarked(match: AirMatch): number | null {
  return match.games.findLast((game) => game.marked)?.position ?? null;
}

// ── scenes ────────────────────────────────────────────────────────────────

/**
 * The scene viewers see. The one layer shows what was asked for last; that also
 * counts for an OBS that keeps its scenes to itself.
 */
export function shownScene(obs: CastObs | null, state: Pick<CastState, "scene">): CastSceneKey | null {
  return obs && !obs.live && obs.level >= OBS_LEVEL.readUser ? obs.scene : state.scene;
}

/** Whether what `shownScene` answers is known, and not only what was asked for last. */
export const tellsScene = (obs: CastObs | null): boolean =>
  obs !== null && (obs.live || obs.level >= OBS_LEVEL.readUser);

/** Why a scene button cannot work: no OBS, no right to switch in it, or no such scene there. */
export type SceneBlock = "offline" | "access" | "missing";

export function sceneBlock(obs: CastObs | null, scene: CastSceneKey): SceneBlock | null {
  if (!obs) return "offline";
  if (obs.live) return null;
  if (obs.level < OBS_LEVEL.advanced) return "access";
  return obs.scenes.includes(scene) ? null : "missing";
}
