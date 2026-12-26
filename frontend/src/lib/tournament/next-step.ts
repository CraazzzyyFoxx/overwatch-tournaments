import { FFA_STAGE_TYPES, INDIVIDUAL_SWISS_STAGE_TYPES } from "@/lib/bracket/projection";
import { getEncounterWinner, isEncounterCompleted, isEncounterLive } from "@/lib/encounter/status";
import {
  isCheckInOpen,
  nodesOfKind,
  poolRegistrationNodeIds,
  registrationIntake,
  registrationNodeConfig
} from "@/lib/tournament/flow-nodes";
import { hasPlayStarted } from "@/lib/tournament/stages";
import type { Encounter, EncounterTeam } from "@/types/encounter.types";
import type { TournamentFlowNode } from "@/types/flow.types";
import type { Registration } from "@/types/registration.types";
import type { StageSummary, Standings, Tournament } from "@/types/tournament.types";

export interface StepTeam {
  id: number;
  name: string;
}

/** What a rostered player waits for or plays next. */
export type TeamStep =
  | { kind: "team"; team: StepTeam }
  | { kind: "match"; team: StepTeam; encounter: Encounter; opponent: EncounterTeam }
  | { kind: "waitingOpponent"; encounter: Encounter }
  | {
      kind: "waitingRound";
      result: "won" | "lost" | "drawn";
      score: string;
      opponent: string;
    };

export type NextStep =
  | TeamStep
  | { kind: "review" }
  | { kind: "incomplete"; reason?: string | null }
  /** `checkIn` null: the tournament holds none. `startsAt` null: its time is not set. */
  | { kind: "approved"; checkIn: { startsAt: string | null } | null }
  | { kind: "checkIn"; endsAt: string | null; formsTeams: boolean }
  | { kind: "checkInMissed" }
  | { kind: "waitingTeams"; formsTeams: boolean }
  | { kind: "noTeam" };

type StepTournament = Pick<Tournament, "status" | "stages" | "flow_nodes">;
type SwissVerdict = Pick<Standings, "team_id" | "stage_id" | "swiss_status" | "bye_rounds">;

/** Entries that are out of the tournament, whoever took them out. */
const OUT: Record<string, true> = { withdrawn: true, rejected: true, banned: true };

/** Whether the viewer still has an entry the tournament counts. */
export function isEntryActive(
  registration: Pick<Registration, "status"> | null | undefined
): registration is Pick<Registration, "status"> {
  return registration != null && OUT[registration.status] !== true;
}

const formationsOf = (tournament: StepTournament, node: Pick<TournamentFlowNode, "id">) =>
  nodesOfKind(tournament, "formation").filter((formation) =>
    poolRegistrationNodeIds(formation).includes(node.id)
  );

/** Whether every formation fed by this registration node has finished its teams. */
export function areTeamsFormed(
  tournament: StepTournament,
  node: Pick<TournamentFlowNode, "id">
): boolean {
  const formations = formationsOf(tournament, node);
  return formations.length > 0 && formations.every((formation) => formation.status === "completed");
}

/** The team's own series, in playing order. A stage still in preview is the organizer's draft, and its rooms are shut. */
function teamSeries(
  tournament: Pick<Tournament, "stages">,
  teamId: number,
  series: readonly Encounter[]
): Encounter[] {
  const stages = new Map(tournament.stages.map((stage) => [stage.id, stage]));
  const stageOf = (encounter: Encounter) => stages.get(encounter.stage_id ?? 0);
  return series
    .filter((encounter) => {
      const stage = stageOf(encounter);
      const preview = stage !== undefined && !stage.is_published && stage.status !== "completed";
      return !preview && encounter.teams.some((seat) => seat.team_id === teamId);
    })
    .sort(
      (a, b) =>
        (stageOf(a)?.order ?? 0) - (stageOf(b)?.order ?? 0) || a.round - b.round || a.id - b.id
    );
}

/**
 * The running Swiss stage whose next round could still pair the team, and the series it played last there. Only Swiss
 * pairs round by round: a round robin has every series from the start, a bracket seats the winner ahead.
 */
function openSwiss(
  tournament: Pick<Tournament, "stages">,
  mine: readonly Encounter[]
): { stage: StageSummary; last: Encounter } | null {
  const last = mine.at(-1);
  if (!last || !mine.every(isEncounterCompleted)) return null;
  const stage = tournament.stages.find((item) => item.id === last.stage_id);
  return stage?.stage_type === "swiss" && stage.status === "live" && last.round < stage.max_rounds
    ? { stage, last }
    : null;
}

// Loose checks throughout: the server leaves empty fields out, so what the types call `null` arrives as `undefined`.
/** A threshold may have stopped pairing the team (`swiss_status`), or it sits the last round out (`bye_rounds`). */
const isRoundInDoubt = ({ stage, last }: { stage: StageSummary; last: Encounter }) =>
  stage.swiss_qualify_wins != null ||
  stage.swiss_eliminate_losses != null ||
  last.round === stage.max_rounds - 1;

/** Whether only the standings can tell if the team plays another round. */
export function needsSwissVerdict(
  tournament: Pick<Tournament, "stages">,
  teamId: number,
  series: readonly Encounter[]
): boolean {
  const swiss = openSwiss(tournament, teamSeries(tournament, teamId, series));
  return swiss !== null && isRoundInDoubt(swiss);
}

/**
 * The step of a player who is on a team, off the team's series alone. `null` for a team with nothing left to wait for:
 * an eliminated one is never promised a next round. `standings` is read only where `needsSwissVerdict`.
 */
export function teamStep(
  tournament: Pick<Tournament, "stages">,
  team: StepTeam,
  series: readonly Encounter[],
  standings: readonly SwissVerdict[] | undefined
): TeamStep | null {
  const mine = teamSeries(tournament, team.id, series);
  if (mine.length === 0) {
    // A lobby stage is played outside the series list, so "no series" says nothing there.
    const lobbies = tournament.stages.some(
      (stage) =>
        stage.status === "live" &&
        (FFA_STAGE_TYPES.includes(stage.stage_type) ||
          INDIVIDUAL_SWISS_STAGE_TYPES.includes(stage.stage_type))
    );
    return lobbies ? null : { kind: "team", team };
  }

  const open = mine.filter((encounter) => !isEncounterCompleted(encounter));
  const seated = open.filter(
    (encounter) => encounter.teams.filter((seat) => seat.team_id != null).length === 2
  );
  const next = seated.find(isEncounterLive) ?? seated[0];
  const opponent = next?.teams.find((seat) => seat.team_id != null && seat.team_id !== team.id);
  if (next && opponent) return { kind: "match", team, encounter: next, opponent };
  if (open.length > 0) return { kind: "waitingOpponent", encounter: open[0] };

  const swiss = openSwiss(tournament, mine);
  if (!swiss) return null;
  if (isRoundInDoubt(swiss)) {
    const row = standings?.find(
      (item) => item.team_id === team.id && item.stage_id === swiss.stage.id
    );
    if (!row || row.swiss_status != null || row.bye_rounds?.includes(swiss.stage.max_rounds)) {
      return null;
    }
  }
  const own = swiss.last.teams.find((seat) => seat.team_id === team.id);
  const other = swiss.last.teams.find((seat) => seat !== own);
  if (!own || !other) return null;
  const winner = getEncounterWinner(swiss.last);
  return {
    kind: "waitingRound",
    result: winner === null ? "drawn" : winner === own.slot ? "won" : "lost",
    score: `${own.score}:${other.score}`,
    opponent: other.name
  };
}

/**
 * What the tournament expects from the viewer now, or `null` when there is nothing to say.
 *
 * `node` is the registration node the viewer's entry is bound to (`useViewerRegistrationNode`). `team` is `undefined`
 * while it is being read (only check-in does not wait for it) and `null` for a viewer who is on none.
 */
export function nextStep(
  {
    tournament,
    node,
    registration,
    team,
    series,
    standings
  }: {
    tournament: StepTournament;
    node: TournamentFlowNode | null;
    registration: Pick<Registration, "status" | "checked_in" | "status_reason"> | null | undefined;
    team: StepTeam | null | undefined;
    series: readonly Encounter[];
    standings?: readonly SwissVerdict[];
  },
  now: number
): NextStep | null {
  if (tournament.status === "completed" || tournament.status === "archived") return null;
  if (!node || !isEntryActive(registration)) return null;

  const approved = registration.status === "approved";
  const checkedIn = registration.checked_in === true;
  const formations = formationsOf(tournament, node);
  // A team that signed up whole is not put together from whoever checked in.
  const formsTeams = formations.length > 0 && registrationIntake(tournament, node) === "solo";
  const window = node.schedule.find((entry) => entry.phase === "check_in");

  if (approved && !checkedIn && isCheckInOpen(node, now)) {
    return { kind: "checkIn", endsAt: window?.ends_at ?? null, formsTeams };
  }
  if (team === undefined) return null;
  if (team) return teamStep(tournament, team, series, standings);

  const formed = areTeamsFormed(tournament, node);
  const started = hasPlayStarted(tournament.status, tournament.stages);
  // Whether this entry's own teams are past it. A later intake forms its teams while the first day is already played.
  const settled = formations.length > 0 ? formed : started;

  if (!approved) {
    if (settled) return null;
    return registration.status === "insufficient_data"
      ? { kind: "incomplete", reason: registration.status_reason }
      : { kind: "review" };
  }

  if (!checkedIn) {
    const holdsCheckIn = registrationNodeConfig(node).check_in || window !== undefined;
    const startsAhead = window !== undefined && Date.parse(window.starts_at) > now;
    const ahead =
      node.status === "draft" ||
      node.status === "open" ||
      (node.status === "check_in" && startsAhead);
    if (ahead && !settled) {
      return {
        kind: "approved",
        checkIn: holdsCheckIn ? { startsAt: startsAhead ? window.starts_at : null } : null
      };
    }
    if (!ahead && (holdsCheckIn || node.status === "check_in") && !(started && settled)) {
      return { kind: "checkInMissed" };
    }
  }

  if (!settled) {
    return checkedIn || formsTeams
      ? { kind: "waitingTeams", formsTeams }
      : { kind: "approved", checkIn: null };
  }
  // Without a formation nobody made teams the viewer could be missing from; individual rounds redraw them every round.
  const reshuffled = tournament.stages.some((stage) =>
    INDIVIDUAL_SWISS_STAGE_TYPES.includes(stage.stage_type)
  );
  return formed && !reshuffled ? { kind: "noTeam" } : null;
}
