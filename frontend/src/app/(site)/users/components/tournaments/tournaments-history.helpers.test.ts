import { describe, expect, it } from "vitest";

import {
  groupEncountersByStage,
  tournamentAggregate
} from "@/app/(site)/users/components/tournaments/tournaments-history.helpers";
import type { EncounterWithUserStats, UserTournament } from "@/types/user.types";

describe("tournamentAggregate", () => {
  it("reads one tournament's record and map tallies", () => {
    const t = { won: 3, lost: 1, draw: 2, maps_won: 7, maps_lost: 5 } as UserTournament;

    expect(tournamentAggregate(t)).toEqual({ won: 3, lost: 1, draw: 2, mapsWon: 7, mapsLost: 5 });
  });

  it("counts an absent tally as zero", () => {
    expect(tournamentAggregate({} as UserTournament)).toEqual({ won: 0, lost: 0, draw: 0, mapsWon: 0, mapsLost: 0 });
  });
});

describe("groupEncountersByStage", () => {
  it("lists a series with no known own side without counting it as a draw", () => {
    const series = (id: number, teamId: number) =>
      ({
        id,
        name: `E${id}`,
        user_team_id: null,
        stage: { id: 1, name: "Groups" },
        teams: [
          { id: id * 10 + 1, slot: 1, team_id: teamId, name: "A", score: 0, placement: null, players: [] },
          { id: id * 10 + 2, slot: 2, team_id: 99, name: "B", score: 2, placement: null, players: [] }
        ],
        matches: []
      }) as unknown as EncounterWithUserStats;

    const [stage] = groupEncountersByStage({ team_id: 5, encounters: [series(1, 5), series(2, 6)] }, 7);

    expect(stage.encounters).toHaveLength(2);
    expect([stage.won, stage.lost, stage.drawn]).toEqual([0, 1, 0]);
  });
});
