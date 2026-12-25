import type {
  PickBanPlayableHeroes,
  PickBanResolvedStep,
  PickBanState,
  PickBanStepAction,
  PickBanTrial,
  PickBanTrialTeam
} from "@/types/tournament.types";

/** One turn as a sentence needs it: who, what, which items. */
export interface StoryTurn {
  key: string;
  /** null: the engine settled it. */
  team: PickBanTrialTeam | null;
  action: PickBanStepAction;
  items: number[];
  /** The side a `side_pick` chose, by its code; such a turn has no items. */
  side: string | null;
}

export interface StoryMap {
  position: number;
  /** false: the series was decided before this map. */
  needed: boolean;
  winner: PickBanTrialTeam | null;
  /** How the map was settled; empty when the whole order was settled before the first map. */
  mapTurns: StoryTurn[];
  mapId: number | null;
  /** The only heroes this map is played with; null = every one. */
  playable: PickBanPlayableHeroes | null;
  heroTurns: StoryTurn[];
  /** Heroes still banned from earlier maps. */
  carried: number[];
  bannedCount: number;
  /** The heroes the teams may still play. */
  left: number[];
}

export interface MatchStory {
  /** The veto of a shared list, played out before the first map. */
  before: StoryTurn[];
  maps: StoryMap[];
  /** The longest the turns can take together; null when some turn has no limit. */
  seconds: number | null;
}

const isTeam = (actor: number | null | undefined): actor is PickBanTrialTeam =>
  actor === 1 || actor === 2;

const settlesMap = (turn: StoryTurn) => turn.action === "pick" || turn.action === "decider";

function turnsOf(state: PickBanState, steps: readonly PickBanResolvedStep[]): StoryTurn[] {
  return steps.flatMap((step) =>
    step.actors.flatMap((actor) => {
      const answer = state.submissions.find(
        (one) => one.step_index === step.index && (one.encounter_team_id ?? null) === actor
      );
      if (answer == null || answer.items.length === 0) return [];
      const items = answer.items.map((item) => item.item_id);
      const choosesSide = step.action === "side_pick";
      return [
        {
          key: `${step.index}:${actor}`,
          team: isTeam(actor) ? actor : null,
          action: step.action,
          items: choosesSide ? [] : items,
          side: choosesSide ? (state.sides[items[0]] ?? null) : null
        }
      ];
    })
  );
}

/**
 * The longest the captains can think, every turn of both rooms added up; a blind turn is one for both teams. A turn
 * whose clock runs out and still waits for its team has no limit.
 */
function thinkingTime(steps: readonly PickBanResolvedStep[]): number | null {
  const turns = steps.filter((step) => step.actors.some(isTeam));
  if (turns.some((step) => step.timer_seconds == null || step.on_timeout === "wait")) return null;
  return turns.reduce((total, step) => total + (step.timer_seconds ?? 0), 0);
}

/** A played-out trial as the preview tells it, map by map; it stops at the map the match cannot get past. */
export function matchStory({ map, hero, dead_end }: PickBanTrial, bestOf: number): MatchStory {
  const before = turnsOf(
    map,
    map.sequence.filter((step) => step.round == null)
  );
  const order = before.filter(settlesMap).flatMap((turn) => turn.items);
  const played = Math.min(bestOf, dead_end?.map ?? bestOf);
  // A finished map keeps only the heroes something was done to, so the whole list is every map's put together.
  const heroes = [...new Set(hero.pool.map((entry) => entry.item_id))];

  const maps = Array.from({ length: played }, (_, index): StoryMap => {
    const position = index + 1;
    const mapTurns = turnsOf(
      map,
      map.sequence.filter((step) => step.round === position)
    );
    const game = map.games?.find((one) => one.position === position && one.state === "confirmed");
    const winner = game?.results.find((line) => (line.score ?? 0) > 0)?.encounter_team_id;
    const banned = hero.pool.filter(
      (entry) => entry.round === position && entry.status === "banned"
    );
    const off = new Set(banned.map((entry) => entry.item_id));
    const playable = hero.playable?.find((one) => one.round === position) ?? null;
    return {
      position,
      needed: winner != null || map.series?.ended !== true,
      winner: isTeam(winner) ? winner : null,
      mapTurns,
      mapId: mapTurns.find(settlesMap)?.items[0] ?? order[index] ?? null,
      playable,
      heroTurns: turnsOf(
        hero,
        hero.sequence.filter((step) => step.round === position)
      ),
      carried: banned
        .filter((entry) => entry.carried_from_round != null)
        .map((entry) => entry.item_id),
      bannedCount: off.size,
      left: (playable?.item_ids ?? heroes).filter((id) => !off.has(id))
    };
  });
  return { before, maps, seconds: thinkingTime([...map.sequence, ...hero.sequence]) };
}
