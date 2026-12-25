import { expect, it } from "vitest";

import type { MatchWithStats } from "@/types/encounter.types";

import castMapPlayers from "./cast";

const hero = (id: number, name: string, cls: string) => ({ id, name, image_path: `/${name}.png`, attrs: { class: cls } });
const HEROES = [hero(1, "moira", "support"), hero(2, "mauga", "tank"), hero(3, "ashe", "damage")];

/** Seven players of one team: hero, impact rank, hero seconds. */
const TEAM: [heroId: number, rank: number | null, seconds: number][] = [
  [1, 1, 600],
  [3, 4, 600],
  [2, 6, 600],
  [3, 2, 600],
  [1, 5, 600],
  [2, 7, 600],
  [1, null, 20]
];
const factsOf = (team: typeof TEAM) => team.flatMap(([heroId, rank, seconds], index) => {
  const fact = (stat_code: string, value: number, entity_id: number | null = null, segment = 0) => ({
    encounter_team_id: 501,
    workspace_member_id: index + 1,
    entity_id,
    segment,
    stat_code,
    value
  });
  return [
    fact("hero_time_played", seconds, heroId),
    // A shorter stay on another hero, and one round's own numbers: neither is the map's.
    fact("hero_time_played", seconds / 10, heroId === 3 ? 2 : 3),
    fact("eliminations", 99, null, 1),
    fact("eliminations", 10 + index),
    fact("deaths", 0),
    ...(rank === null ? [] : [fact("impact_rank", rank)])
  ];
});
const matchOf = (team: typeof TEAM, more: object[] = []) => ({
  participants: [501, 502].map((encounter_team_id, index) => ({ encounter_team_id, slot: index + 1, name: "" })),
  statistics: {
    members: team.map((_, index) => ({
      encounter_team_id: 501,
      workspace_member_id: index + 1,
      player_id: index + 1,
      display: { name: `P${index + 1}` }
    })),
    facts: [...factsOf(team), ...more],
    entities: HEROES
  }
}) as unknown as MatchWithStats;
const match = matchOf(TEAM);

it("lists a team as the match page does, six at most, each with the hero of most of the map", () => {
  const { players } = castMapPlayers(match)!;
  // Tanks, damage, support; the better impact rank first, whoever has none last.
  expect(players.map(({ name }) => name)).toEqual(["P3", "P6", "P4", "P2", "P1", "P5"]);
  expect(players.map(({ heroUrl }) => heroUrl)).toEqual(["/mauga.png", "/mauga.png", "/ashe.png", "/ashe.png", "/moira.png", "/moira.png"]);
  expect(players.filter(({ best }) => best).map(({ name }) => name)).toEqual(["P1"]);
  expect(players[4]).toMatchObject({ encounterTeamId: 501, values: { eliminations: 10, deaths: 0 } });
  expect(players[4].values).not.toHaveProperty("healing");
});

it("keeps the best player when the cut would lose him", () => {
  const { players } = castMapPlayers(matchOf([[2, 2, 600], [2, 3, 600], [3, 4, 600], [3, 5, 600], [3, 6, 600], [3, 7, 600], [1, 1, 600]]))!;
  expect(players.map(({ name }) => name)).toEqual(["P1", "P2", "P3", "P4", "P5", "P7"]);
  expect(players.at(-1)!.best).toBe(true);
});

it("tells of the healing of who heals and of the damage of the others, who have no zero to show", () => {
  const fact = (workspace_member_id: number, stat_code: string, value: number) => ({
    encounter_team_id: 501,
    workspace_member_id,
    entity_id: null,
    segment: 0,
    stat_code,
    value
  });
  const { players } = castMapPlayers(
    matchOf(TEAM.slice(0, 2), [
      fact(1, "hero_damage_dealt", 900),
      fact(1, "healing_dealt", 8000),
      fact(2, "hero_damage_dealt", 5000),
      fact(2, "healing_dealt", 0)
    ])
  )!;
  expect(players).toMatchObject([
    { name: "P2", told: ["eliminations", "deaths", "damage"], values: { damage: 5000 } },
    { name: "P1", told: ["eliminations", "deaths", "healing"], values: { damage: 900, healing: 8000 } }
  ]);
  expect(players[0].values).not.toHaveProperty("healing");
});

it("has no table for a match that is not a duel", () => {
  expect(castMapPlayers({ ...match, participants: match.participants.slice(0, 1) })).toBeNull();
});
