import { describe, expect, it } from "vitest";

import type { Encounter, Match } from "@/types/encounter.types";
import {
  buildSeriesSlots,
  encounterSeatScore,
  getSeriesSeconds,
  getSeriesVerdict,
  liveMap,
  looseSlots,
  slotsTellSeries
} from "@/lib/encounter/detail";
import { duelWinner } from "@/lib/encounter/seats";

/** The encounter's two seats (participations 1 and 2, teams 1 and 2), with a standing each. */
function duelOf(scoreOne: number, scoreTwo: number): Encounter["teams"] {
  return [
    { id: 1, slot: 1, team_id: 1, name: "A", seed: null, score: scoreOne, placement: null, active: true },
    { id: 2, slot: 2, team_id: 2, name: "B", seed: null, score: scoreTwo, placement: null, active: true }
  ];
}

/** A parsed map: participations 1 and 2 (the encounter's seats) with the log's observed scores, `time` seconds long. */
function match(id: number, home: number, away: number, time: number | null = 600): Match {
  return {
    id,
    created_at: "1970-01-01T00:00:00Z",
    updated_at: null,
    played_at: null,
    workspace_id: 1,
    discipline: "overwatch",
    encounter_id: 10,
    encounter_game_id: null,
    map_index: id,
    map_id: id,
    map: null,
    encounter: null,
    duration_s: time,
    log_name: null,
    raw_status: null,
    raw_available: false,
    participants: [
      { encounter_team_id: 1, slot: 1, source_position: 0, tournament_team_id: 1, name: "A", result: null, team_facts: { score: home } },
      { encounter_team_id: 2, slot: 2, source_position: 1, tournament_team_id: 2, name: "B", result: null, team_facts: { score: away } }
    ]
  };
}

function encounter(overrides: Partial<Encounter> = {}): Encounter {
  return {
    id: 10,
    created_at: new Date(0),
    updated_at: null,
    name: "A vs B",
    slot_count: 2,
    scoring_preset: "wins",
    round: 1,
    best_of: 5,
    tournament_id: 3,
    stage_id: null,
    stage_item_id: null,
    challonge_id: null,
    status: "completed",
    closeness: null,
    has_logs: false,
    result_status: "none",
    scheduled_at: null,
    started_at: null,
    ended_at: null,
    played_at: null,
    is_live: false,
    is_final: false,
    current_map_index: null,
    confirmed_at: null,
    result_source: null,
    result_version: 0,
    matches: [],
    games: [],
    teams: duelOf(0, 0),
    tournament: {} as Encounter["tournament"],
    ...overrides
  };
}

describe("duelWinner", () => {
  it("names the higher score's slot and treats a level map as drawn", () => {
    expect(duelWinner({ one: 2, two: 1 })).toBe(1);
    expect(duelWinner({ one: 1, two: 2 })).toBe(2);
    expect(duelWinner({ one: 1, two: 1 })).toBeNull();
  });
});

describe("parsed scores from the encounter's seats", () => {
  // The lobby put the encounter's slot-2 team first: the log lists participation 2 first.
  const flipped = (id: number, home: number, away: number): Match => {
    const base = match(id, away, home);
    // Participation 2 is listed first and scored `home`; participation 1 scored `away`.
    return { ...base, participants: [...base.participants].reverse().map((p, i) => ({ ...p, source_position: i })) };
  };

  it("turns a log recorded with the sides flipped around", () => {
    expect(encounterSeatScore(flipped(1, 0, 3), encounter())).toEqual({ one: 3, two: 0 });
  });
});

describe("slotsTellSeries", () => {
  const unnumbered = { ...match(9, 2, 0), map_index: null };
  const tells = (overrides: Partial<Encounter>) => {
    const value = encounter({ best_of: 3, ...overrides });
    return slotsTellSeries(value, buildSeriesSlots(value));
  };

  it("lets an empty slot read as unplayed only when every map of the series is accounted for", () => {
    expect(tells({ matches: [match(1, 2, 0), match(2, 2, 1)] })).toBe(true);
    expect(tells({ status: "pending", matches: [] })).toBe(true);
    // The log without a position may be the empty slot's own.
    expect(tells({ matches: [match(1, 2, 0), unnumbered] })).toBe(false);
    expect(tells({ best_of: 1, matches: [match(1, 2, 0), unnumbered] })).toBe(true);
    // Finished, and not one of its maps was recorded.
    expect(tells({ matches: [] })).toBe(false);
  });
});

describe("buildSeriesSlots", () => {
  it("pads unplayed slots up to the format so a 3-0 Bo5 still shows five", () => {
    const slots = buildSeriesSlots(
      encounter({ best_of: 5, matches: [match(1, 2, 0), match(2, 2, 1), match(3, 3, 2)] })
    );
    expect(slots).toHaveLength(5);
    expect(slots.map((slot) => slot.index)).toEqual([1, 2, 3, 4, 5]);
    expect(slots.slice(0, 3).map((slot) => slot.parsedScore)).toEqual([
      { one: 2, two: 0 }, { one: 2, two: 1 }, { one: 3, two: 2 }
    ]);
    expect(slots.every((slot) => slot.winner === null)).toBe(true);
    expect(slots[3].match).toBeNull();
    expect(slots[4].match).toBeNull();
  });

  it("never truncates maps that exceed the declared format", () => {
    const slots = buildSeriesSlots(
      encounter({ best_of: 1, matches: [match(1, 2, 0), match(2, 0, 2), match(3, 2, 1)] })
    );
    expect(slots).toHaveLength(3);
    expect(slots.every((slot) => slot.match !== null)).toBe(true);
  });

  it("does not create slots from the array order or count of unbound history", () => {
    const matches = [7, 8, 9].map((id) => ({
      ...match(id, 2, 1),
      map_id: 21,
      map_index: null
    }));
    const value = encounter({ best_of: 1, matches });
    const slots = buildSeriesSlots(value);
    expect(slots).toHaveLength(1);
    expect(slots[0].match).toBeNull();
    expect(getSeriesSeconds(value)).toBe(1800);
    expect(value.matches.map((row) => row.id)).toEqual([7, 8, 9]);
  });

  it("lists the logs no position claims in the order they were started, without a number", () => {
    const log = (id: number, log_name: string, map_index: number | null = null) => ({
      ...match(id, 2, 1),
      map_index,
      log_name
    });
    const slots = looseSlots(
      encounter({
        matches: [
          log(7, "Log-2024-06-08-19-07-38.txt"),
          log(8, "Log-2024-06-08-18-28-12.txt"),
          log(9, "Log-2024-06-08-18-00-00.txt", 1),
          log(10, "Log-2024-06-08-18-58-03.txt")
        ]
      })
    );
    expect(slots.map((slot) => slot.match?.id)).toEqual([8, 10, 7]);
    expect(slots.every((slot) => slot.index === null && slot.winner === null)).toBe(true);
    expect(slots[0].parsedScore).toEqual({ one: 2, two: 1 });
  });

  it("keeps sparse proven positions without filling gaps from historical rows", () => {
    const slots = buildSeriesSlots(encounter({
      best_of: 1,
      matches: [
        { ...match(7, 2, 1), map_id: 21, map_index: null },
        { ...match(8, 1, 2), map_id: 21, map_index: 3 }
      ]
    }));
    expect(slots.map((slot) => slot.match?.id)).toEqual([undefined, undefined, 8]);
  });

  it("marks the live map only while the series is unfinished", () => {
    const live = buildSeriesSlots(
      encounter({
        status: "pending",
        current_map_index: 1,
        matches: [match(1, 2, 0), match(2, 0, 0)]
      })
    );
    expect(live.map((slot) => slot.isLive)).toEqual([false, true, false, false, false]);

    const done = buildSeriesSlots(
      encounter({ status: "completed", current_map_index: 1, matches: [match(1, 2, 0)] })
    );
    expect(done.some((slot) => slot.isLive)).toBe(false);
  });

  it("takes the first chosen map without a result as the live one when no index is reported", () => {
    const game = (position: number, state: string, name: string | null) =>
      ({
        id: position,
        position,
        map_id: name && position,
        map: name && { id: position, name },
        state,
        teams: []
      }) as unknown as Encounter["games"][number];
    const liveIn = (is_live: boolean, ...games: Encounter["games"]) =>
      liveMap(buildSeriesSlots(encounter({ status: "open", is_live, games })));
    const won = game(1, "confirmed", "Busan");

    expect(liveIn(true, won, game(2, "awaiting_result", "Dorado"), game(3, "awaiting_result", "Ilios"))).toEqual({
      n: 2,
      map: "Dorado"
    });
    expect(liveIn(true, won, game(2, "planned", null))).toBeNull();
    expect(liveIn(false, won, game(2, "awaiting_result", "Dorado"))).toBeNull();
  });

  it("attaches the parsed log to the position it names, and scores from the game", () => {
    // Two contracts for one position: the accepted score decides the map, the
    // parsed log is a separate fact — and a series that plays one map twice
    // would otherwise print the first play's log on the second.
    const slots = buildSeriesSlots(
      encounter({
        best_of: 3,
        matches: [
          { ...match(7, 9, 9), map_id: 21, map_index: 2 },
          { ...match(8, 9, 9), map_id: 21, map_index: 1 },
          { ...match(9, 2, 1), map_id: 21, map_index: null },
          { ...match(10, 1, 2), map_id: 21, map_index: null }
        ],
        games: [
          {
            id: 1,
            position: 1,
            map_id: 21,
            map: null,
            state: "confirmed",
            result_source: "captain_agreement",
            result_version: 1,
            confirmed_at: null,
            teams: [
              { encounter_team_id: 1, score: 2, placement: null, column_values: {}, starting_side: null, replay_code: null },
              { encounter_team_id: 2, score: 1, placement: null, column_values: {}, starting_side: null, replay_code: null }
            ]
          },
          {
            id: 2,
            position: 2,
            map_id: 21,
            map: null,
            state: "awaiting_result",
            result_source: null,
            result_version: 1,
            confirmed_at: null,
            teams: []
          }
        ]
      })
    );
    expect(slots.map((slot) => slot.match?.id)).toEqual([8, 7, undefined]);
    // The 9:9 logs decide nothing: only the game's accepted score does.
    expect(slots.map((slot) => slot.winner)).toEqual([1, null, null]);
  });

  it("keeps the map of a position that has no parsed log yet", () => {
    // A picked position names its map long before a log exists, so the row can
    // still be titled and pictured.
    const slots = buildSeriesSlots(
      encounter({
        best_of: 1,
        matches: [],
        games: [
          {
            id: 1,
            position: 1,
            map_id: 21,
            map: { id: 21, name: "Ilios", image_path: "/ilios.jpg" } as Encounter["games"][number]["map"],
            state: "awaiting_result",
            result_source: null,
            result_version: 0,
            confirmed_at: null,
            teams: []
          }
        ]
      })
    );
    expect(slots[0].match).toBeNull();
    expect(slots[0].game?.map?.name).toBe("Ilios");
  });
});

describe("getSeriesVerdict", () => {
  it("withholds a winner until the series is completed", () => {
    expect(getSeriesVerdict(encounter({ status: "pending", teams: duelOf(1, 0) }))).toEqual(
      {
        outcome: "unplayed",
        winner: null,
        loser: null
      }
    );
  });

  it("names winner and loser once completed", () => {
    expect(getSeriesVerdict(encounter({ teams: duelOf(3, 1) }))).toEqual({
      outcome: "win",
      winner: 1,
      loser: 2
    });
    expect(getSeriesVerdict(encounter({ teams: duelOf(1, 3) }))).toEqual({
      outcome: "win",
      winner: 2,
      loser: 1
    });
  });

  it("reports a completed level series as a draw", () => {
    expect(getSeriesVerdict(encounter({ teams: duelOf(2, 2) })).outcome).toBe("draw");
  });
});

describe("getSeriesSeconds", () => {
  it("sums reported map times and returns null when none reported", () => {
    expect(
      getSeriesSeconds(encounter({ matches: [match(1, 2, 0, 600), match(2, 2, 1, 725)] }))
    ).toBe(1325);
    expect(
      getSeriesSeconds(encounter({ matches: [match(1, 2, 0, null), match(2, 2, 1, null)] }))
    ).toBeNull();
    expect(getSeriesSeconds(encounter({ matches: [] }))).toBeNull();
  });
});
