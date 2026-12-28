import { describe, expect, it } from "vitest";

import type {
  PickBanEntry,
  PickBanProblem,
  PickBanResolvedStep,
  PickBanState,
  PickBanStepAction,
  PickBanTrial,
  PickBanTrialTeam
} from "@/types/tournament.types";

import { matchStory } from "./match-story";

interface Move {
  round: number | null;
  action: PickBanStepAction;
  /** null: the engine's own step. */
  team: PickBanTrialTeam | null;
  items: number[];
  timer?: number | null;
}

const room = (moves: Move[], rest: Partial<PickBanState> = {}): PickBanState =>
  ({
    sequence: moves.map(
      ({ round, action, team, timer = 60 }, index) =>
        ({ index, round, action, actors: [team], timer_seconds: timer }) as PickBanResolvedStep
    ),
    submissions: moves.map(({ team, items }, index) => ({
      step_index: index,
      encounter_team_id: team,
      items: items.map((item_id) => ({ item_id, target_player_id: null }))
    })),
    pool: [],
    sides: ["blue", "red"],
    ...rest
  }) as unknown as PickBanState;

const won = (winners: PickBanTrialTeam[], ended: boolean) =>
  ({
    games: winners.map((winner, index) => ({
      position: index + 1,
      state: "confirmed",
      results: [1, 2].map((team) => ({ encounter_team_id: team, score: team === winner ? 1 : 0 }))
    })),
    series: { ended }
  }) as unknown as Partial<PickBanState>;

const hero = (
  round: number,
  item_id: number,
  status: PickBanEntry["status"],
  carried_from_round: number | null = null
) => ({ round, item_id, status, carried_from_round }) as PickBanEntry;

const story = (map: PickBanState, heroes: PickBanState, dead_end: PickBanProblem | null = null) =>
  matchStory({ map, hero: heroes, dead_end } as PickBanTrial, 3);

describe("matchStory", () => {
  it("tells each map: who banned what, what is left to play, and which map the series never reached", () => {
    const { maps, before } = story(
      room(
        [
          { round: 1, action: "ban", team: 1, items: [11] },
          { round: 1, action: "ban", team: 2, items: [12] },
          { round: 1, action: "decider", team: null, items: [13] },
          { round: 2, action: "pick", team: 2, items: [14] }
        ],
        won([1, 1], true)
      ),
      room([])
    );

    expect(before).toEqual([]);
    expect(maps.map((map) => [map.mapId, map.winner, map.needed])).toEqual([
      [13, 1, true],
      [14, 1, true],
      [null, null, false]
    ]);
    expect(maps[0].mapTurns.map((turn) => [turn.team, turn.action, turn.items])).toEqual([
      [1, "ban", [11]],
      [2, "ban", [12]],
      [null, "decider", [13]]
    ]);
  });

  it("puts a shared list's veto before the match and hands its maps out in order", () => {
    const { maps, before } = story(
      room([
        { round: null, action: "ban", team: 1, items: [11] },
        { round: null, action: "pick", team: 2, items: [12] },
        { round: null, action: "pick", team: 1, items: [13] },
        { round: null, action: "decider", team: null, items: [14] }
      ]),
      room([])
    );

    expect(before).toHaveLength(4);
    expect(maps.map((map) => map.mapId)).toEqual([12, 13, 14]);
    expect(maps.every((map) => map.mapTurns.length === 0)).toBe(true);
  });

  it("counts the heroes left by the whole list, although a finished map keeps only its bans", () => {
    const { maps } = story(
      room([], won([1, 2], false)),
      room([], {
        pool: [
          hero(1, 101, "banned"),
          hero(2, 101, "banned", 1),
          hero(2, 102, "banned"),
          hero(2, 103, "available"),
          hero(2, 104, "protected")
        ]
      })
    );

    expect(maps[0].left).toEqual([102, 103, 104]);
    expect(maps[1]).toMatchObject({ bannedCount: 2, carried: [101], left: [103, 104] });
  });

  it("tells the maps only some heroes are played on, and counts what is left out of those", () => {
    const { maps } = story(
      room([], won([1, 2], false)),
      room([], {
        pool: [hero(2, 101, "banned"), hero(2, 103, "available")],
        playable: [{ round: 2, item_ids: [101, 102], bans: true }]
      })
    );
    expect(maps.map((map) => map.playable?.item_ids ?? null)).toEqual([null, [101, 102], null]);
    expect(maps[1].left).toEqual([102]);
  });

  it("names the side a team chose, not its number", () => {
    const { maps } = story(
      room([]),
      room([{ round: 1, action: "side_pick", team: 2, items: [1] }])
    );
    expect(maps[0].heroTurns).toMatchObject([
      { team: 2, action: "side_pick", items: [], side: "red" }
    ]);
  });

  it("stops at the map the match cannot get past", () => {
    const stuck = { code: "no_maps_left", kind: "map", map: 2 } as PickBanProblem;
    expect(story(room([], won([1], false)), room([]), stuck).maps).toHaveLength(2);
  });

  it("adds up both rooms' clocks, and gives no total when a team may think forever", () => {
    const turns: Move[] = [
      { round: 1, action: "ban", team: 1, items: [11] },
      { round: 1, action: "decider", team: null, items: [12], timer: null }
    ];
    const heroTurn: Move = { round: 1, action: "ban", team: 2, items: [101], timer: 90 };
    expect(story(room(turns), room([heroTurn])).seconds).toBe(150);
    expect(story(room(turns), room([{ ...heroTurn, timer: null }])).seconds).toBeNull();
  });
});
