// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { loadCastMap } from "@/disciplines/registry/cast";
import { TEMPLATE_DOCUMENT } from "@/lib/cast/template";
import ru from "@/i18n/messages/ru.json";

import { castNeeds, castSourceOf, useCastData, type CastData, type CastNeed, type CastSource } from "./useCastData";
import type { ReceivedCastState } from "./useCastState";
import { useHeldMatch } from "./useHeldMatch";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  topics: new Map<string, (event: { data: unknown }) => void>(),
  confirmed: new Map<string, () => void>(),
  encounter: vi.fn(),
  room: vi.fn(),
  card: vi.fn(),
  encounters: vi.fn(),
  match: vi.fn(),
  standings: vi.fn(),
  stages: [] as object[]
}));
vi.mock("@/services/realtime.service", () => ({
  realtimeClient: {
    subscribe: (topic: string, onEvent: (event: { data: unknown }) => void, onSubscribed: () => void) => {
      api.topics.set(topic, onEvent);
      api.confirmed.set(topic, onSubscribed);
      return () => api.topics.delete(topic);
    }
  }
}));
vi.mock("@/services/workspace.service", () => ({
  default: { getById: async (id: number) => ({ id, name: "GNC", icon_url: null, branding_enabled: false, brand_primary: null, effective_division_grid_versions: {} }) }
}));
vi.mock("@/services/tournament.service", () => ({
  default: { getPublicOverview: async (id: number) => ({ id, name: "Winter", discipline: "overwatch", stages: api.stages, sponsors: [], status: "live" }), getStandings: api.standings }
}));
vi.mock("@/services/encounter.service", () => ({ default: { getEncounter: api.encounter, getAll: api.encounters, getMatch: api.match } }));
vi.mock("@/services/pickBan.service", () => ({ default: { getPickBanState: api.room } }));
vi.mock("@/services/user.service", () => ({ default: { getDraftCard: api.card } }));
vi.mock("@/services/discipline.service", () => ({ default: { metadata: async () => null } }));
vi.mock("@/services/catalog.service", () => ({ default: { list: async () => ({ results: [] }) } }));

const encounter = (id: number, score = 0) => ({
  id,
  discipline: "overwatch",
  best_of: 3,
  round: 1,
  status: "open",
  stage_id: null,
  games: [],
  matches: [],
  teams: [1, 2].map((slot) => ({
    id: id * 10 + slot,
    slot,
    team_id: id * 100 + slot,
    name: `Team ${id}-${slot}`,
    score: slot === 1 ? score : 0,
    team: { name: `Team ${id}-${slot}`, image_url: null, captain_id: id * 1000 + slot, players: [] }
  }))
});
const source = (encounterId: number | null): CastSource => ({
  workspaceId: 5,
  tournamentId: 72,
  encounterId,
  nextEncounterId: null,
  swapped: false,
  marks: [],
  pauseUntil: null
});

let client: QueryClient;
let root: Root;
const drawn = { data: null as CastData | null };

function Probe({ from, needs }: Readonly<{ from: CastSource; needs: readonly CastNeed[] }>) {
  const { data } = useCastData(from, needs);
  return <output ref={() => void Object.assign(drawn, { data })} />;
}
const flush = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
/** The next event comes a second later: `readAfresh` merges those of one second. */
const later = () => {
  const now = performance.now.bind(performance);
  performance.now = () => now() + 1_000;
};
async function show(from: CastSource, needs: readonly CastNeed[] = ["series"]) {
  act(() =>
    root.render(
      <NextIntlClientProvider locale="ru" messages={ru} timeZone="UTC">
        <QueryClientProvider client={client}>
          <Probe from={from} needs={needs} />
        </QueryClientProvider>
      </NextIntlClientProvider>
    )
  );
  await flush();
}

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  drawn.data = null;
  api.topics.clear();
  api.stages = [];
  api.encounter.mockReset().mockImplementation(async (id: number) => encounter(id));
  api.room.mockReset().mockResolvedValue({ session: null, pool: [], sequence: [], submissions: [], acting_team_ids: [], games: [] });
  api.card.mockReset().mockResolvedValue({ characters: [] });
  client = new QueryClient();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
});

describe("useCastData", () => {
  it("keeps the old match on the screen until the new one can be drawn", async () => {
    await show(source(1));
    expect(drawn.data?.match?.teams.a.name).toBe("Team 1-1");

    let answer = (_: unknown) => {};
    api.encounter.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
    await show(source(2));
    expect(drawn.data?.match?.encounterId).toBe(1);
    answer(encounter(2));
    await flush();
    expect(drawn.data?.match?.encounterId).toBe(2);
  });

  it("does not wait for ever for what a picture can do without", async () => {
    api.card.mockRejectedValue(new Error("down"));
    // The service's own way to say a read failed.
    api.room.mockResolvedValue(null);
    await show(source(1));
    expect(drawn.data?.match).toMatchObject({ encounterId: 1, teams: { a: { captainHeroUrl: null } } });
  });

  it("shows a new score when the tournament says it changed, and the old one when that read fails", async () => {
    await show(source(1));
    api.encounter.mockImplementation(async (id: number) => encounter(id, 1));
    const changed = () => {
      later();
      act(() => api.topics.get("tournament:72:invalidation")!({ data: { resources: ["tournament.encounters"] } }));
    };
    changed();
    await flush();
    expect(drawn.data?.match?.score).toEqual({ a: 1, b: 0 });

    api.encounter.mockRejectedValue(new Error("down"));
    changed();
    await flush();
    expect(drawn.data?.match?.score).toEqual({ a: 1, b: 0 });
  });

  it("reads only what the scene draws", async () => {
    await show(source(1), castNeeds(TEMPLATE_DOCUMENT.scenes.pause));
    expect(drawn.data?.match?.encounterId).toBe(1);
    expect(api.room).not.toHaveBeenCalled();
    expect(api.encounters).not.toHaveBeenCalled();
    expect([...api.topics.keys()]).toEqual(["tournament:72:invalidation"]);
  });

  it("goes on naming the next match once it is on air, until its series is over", async () => {
    await show({ ...source(1), nextEncounterId: 2 }, ["next"]);
    expect(drawn.data?.next?.teams.a.name).toBe("Team 2-1");
    await show(source(2), ["next"]);
    expect(drawn.data?.next?.teams).toMatchObject({ a: { name: "Team 2-1" }, b: { name: "Team 2-2" } });
    // Two marks decide a best of three.
    await show({ ...source(2), marks: [1, 2].map((position) => ({ position, team_id: 201 })) }, ["next"]);
    expect(drawn.data?.next).toBeNull();
  });

  it("asks for the next match, and waits for it, only where it is named", async () => {
    api.encounter.mockImplementation((id: number) => (id === 1 ? Promise.resolve(encounter(1)) : new Promise(() => {})));
    await show({ ...source(1), nextEncounterId: 2 }, ["series"]);
    expect(api.encounter.mock.calls).toEqual([[1]]);
    expect(drawn.data).toMatchObject({ match: { encounterId: 1 }, next: null });
  });

  it("does not trust a first read that began before the topic was heard", async () => {
    let before = (_: unknown) => {};
    api.encounter.mockImplementationOnce(() => new Promise((resolve) => (before = resolve)));
    await show(source(1));
    api.encounter.mockImplementation(async (id: number) => encounter(id, 1));
    act(() => api.confirmed.get("tournament:72:invalidation")!());
    await flush();
    before(encounter(1, 0));
    await flush();
    expect(drawn.data?.match?.score).toEqual({ a: 1, b: 0 });
  });

  it("shows the tables of a stage in the organizer's order, a team without a logo by its captain's hero", async () => {
    api.stages = [{ id: 9, name: "Группы", stage_type: "round_robin", is_active: true, is_completed: false, order: 1 }];
    const row = (item: number, order: number, position: number, image_url: string | null) => ({
      stage_id: 9,
      team_id: item * 10 + position,
      stage_item: { id: item, name: item === 1 ? "A" : "B", order },
      team: { id: item * 10 + position, name: `Team ${item}-${position}`, image_url, captain_id: item * 100 + position },
      position,
      win: 2,
      draw: 0,
      lose: 1,
      points: 2.5
    });
    api.standings.mockResolvedValue([row(1, 2, 2, null), row(1, 2, 1, "/logo.png"), row(2, 1, 1, null)]);
    api.encounters.mockResolvedValue({ results: [] });
    api.card.mockImplementation(async (userId: number) => ({
      characters: [{ character: { image_path: `/hero-${userId}.png`, attrs: {} } }]
    }));
    await show(source(null), ["bracket"]);
    await flush();
    const groups = drawn.data!.bracket!.groups;
    expect(groups.map((group) => [group.id, group.rows.map((entry) => [entry.position, entry.pictureUrl])])).toEqual([
      [2, [[1, "/hero-201.png"]]],
      [1, [[1, "/logo.png"], [2, "/hero-102.png"]]]
    ]);
    expect(groups[0]).toMatchObject({ rows: [{ record: "2–0–1", points: 2.5 }] });
    expect(api.card.mock.calls.map(([userId]) => userId)).not.toContain(101);
  });

  const readAt = (result_version: number, status: string, scores: [number, number]) => ({
    ...encounter(1),
    stage_id: 9,
    result_version,
    status,
    teams: encounter(1).teams.map((seat, index) => ({ ...seat, score: scores[index] }))
  });
  const official = readAt(2, "completed", [0, 2]);
  /** Both maps confirmed for slot 1. */
  const twoWon = {
    ...readAt(2, "completed", [2, 0]),
    games: [1, 2].map((position) => ({
      position,
      state: "confirmed",
      result_version: 1,
      map_id: null,
      teams: [
        { encounter_team_id: 11, score: 2 },
        { encounter_team_id: 12, score: 0 }
      ]
    }))
  };
  it.each([
    ["official, the match behind", readAt(1, "open", [0, 0]), official, { winner: 2, card: [0, 2] }],
    ["official, the bracket behind", official, readAt(1, "open", [0, 0]), { winner: 2, card: [0, 2] }],
    ["corrected, the bracket behind", readAt(3, "completed", [2, 0]), official, { winner: 1, card: [2, 0] }],
    ["corrected, the match behind", official, readAt(3, "completed", [2, 0]), { winner: 1, card: [2, 0] }],
    ["reopened, the bracket behind", readAt(3, "open", [0, 2]), official, { winner: null, card: [0, 2] }],
    ["reopened, the match behind", official, readAt(3, "open", [0, 2]), { winner: null, card: [0, 2] }],
    ["one map corrected, the match behind", twoWon, readAt(3, "open", [1, 1]), { winner: null, card: [1, 1] }]
  ])("shows the later of two reads of a result above and in the bracket: %s", async (_, own, listed, shown) => {
    api.stages = [{ id: 9, name: "Плей-офф", stage_type: "single_elimination", is_active: true, is_completed: false, order: 1 }];
    api.encounter.mockResolvedValue(own);
    api.encounters.mockResolvedValue({ results: [listed] });
    // The caster gave the first map to slot 1, which stands on the right; an official result does not count it.
    const marks = shown.winner === null ? [] : [{ position: 1, team_id: 101 }];
    await show({ ...source(1), swapped: true, marks }, ["bracket"]);
    const { winner, seats } = drawn.data!.bracket!.layout!.nodes[0].data;
    expect({ winner, card: [seats.one.score, seats.two.score] }).toEqual(shown);
    expect(drawn.data!.match!.score).toEqual({ a: shown.card[1], b: shown.card[0] });
  });

  it("draws the stage that has a picture when lobbies run beside it", async () => {
    const live = { is_published: true, is_completed: false, status: "live" };
    api.stages = [
      { ...live, id: 8, name: "Лобби", stage_type: "ffa_league", order: 1 },
      { ...live, id: 9, name: "Группы", stage_type: "round_robin", order: 2 }
    ];
    api.standings.mockResolvedValue([]);
    api.encounters.mockResolvedValue({ results: [] });
    await show(source(null), ["bracket"]);
    expect(drawn.data?.stage).toBe("Группы");
  });

  it("asks for the pictures of forty teams at most, those of the two groups in view first", async () => {
    api.stages = [{ id: 9, name: "Группы", stage_type: "round_robin", is_active: true, is_completed: false, order: 1 }];
    const team = (item: number, position: number) => (item === 6 && position === 3 ? 101 : item * 1000 + position);
    api.standings.mockResolvedValue(
      Array.from({ length: 8 }, (_, index) => index + 1).flatMap((item) =>
        Array.from({ length: 16 }, (_, index) => ({
          stage_id: 9,
          team_id: team(item, index + 1),
          stage_item: { id: item, name: "ABCDEFGH"[item - 1], order: item },
          team: { id: team(item, index + 1), name: "Team", image_url: null, captain_id: item * 10_000 + index },
          position: index + 1,
          win: 0,
          draw: 0,
          lose: 0,
          points: 0
        }))
      )
    );
    api.encounters.mockResolvedValue({ results: [] });
    api.encounter.mockImplementation(async (id: number) => ({ ...encounter(id), stage_id: 9 }));
    await show(source(1), ["bracket"]);
    await flush();
    const asked = api.card.mock.calls.map(([userId]) => userId as number).filter((userId) => userId >= 10_000);
    const byGroup = (item: number) => asked.filter((userId) => Math.floor(userId / 10_000) === item).length;
    expect(asked).toHaveLength(40);
    expect([5, 6, 1, 2].map(byGroup)).toEqual([16, 16, 8, 0]);
  });

  it("knows the stage of a tournament without a match, and reads nothing for its name", async () => {
    api.stages = [{ id: 9, name: "Плей-офф", stage_type: "single_elimination", is_active: true, is_completed: false, order: 1 }];
    api.encounters.mockReset();
    api.standings.mockReset();
    await show(source(null), []);
    expect(drawn.data).toMatchObject({ stage: "Плей-офф", match: null, bracket: null });
    expect(api.encounters).not.toHaveBeenCalled();
    expect(api.standings).not.toHaveBeenCalled();
  });

  it("marks the match after the break as the next one, not as the one on air", async () => {
    api.stages = [{ id: 9, name: "Плей-офф", stage_type: "single_elimination", is_active: true, is_completed: false, order: 1 }];
    api.encounters.mockResolvedValue({ results: [] });
    await show({ ...source(1), upNext: true }, ["bracket"]);
    expect(drawn.data?.match?.upNext).toBe(true);
    expect(drawn.data?.bracket?.air).toEqual({ encounterId: null, nextEncounterId: 1 });
  });

  it("clears the match when the caster ends it", async () => {
    await show(source(1));
    await show(source(null));
    expect(drawn.data).toMatchObject({ match: null, tournament: { name: "Winter" } });
  });
});

describe("the result", () => {
  // Loaded on demand, and the first load takes a busy machine longer than any `flush` waits.
  beforeAll(async () => void (await loadCastMap("overwatch")));
  const official = (position: number, one: number, two: number) => ({
    position,
    state: "confirmed",
    result_version: 1,
    map_id: null,
    teams: [
      { encounter_team_id: 11, score: one },
      { encounter_team_id: 12, score: two }
    ]
  });
  const log = (position: number) => ({ id: 900 + position, map_index: position, map_id: position, map: null, participants: [] });
  /** `/matches/{id}` with one player a side, named after the map; the one of slot 2 is the best. */
  const parsed = (id: number) => ({
    participants: [11, 12].map((encounter_team_id, index) => ({ encounter_team_id, slot: index + 1, name: "" })),
    statistics: {
      members: [11, 12].map((encounter_team_id) => ({
        encounter_team_id,
        workspace_member_id: encounter_team_id,
        player_id: encounter_team_id,
        display: { name: `P${encounter_team_id} of ${id}` }
      })),
      facts: [11, 12].flatMap((encounter_team_id) =>
        [
          ["eliminations", encounter_team_id],
          ["impact_rank", 13 - encounter_team_id]
        ].map(([stat_code, value]) => ({
          encounter_team_id,
          workspace_member_id: encounter_team_id,
          entity_id: null,
          segment: 0,
          stat_code,
          value
        }))
      ),
      entities: []
    }
  });
  const played = (games: object[], logs: object[], rest: object = {}) => ({ ...encounter(1), best_of: 5, games, matches: logs, ...rest });
  const names = () => {
    const rows = drawn.data?.result?.stats?.rows;
    return rows && [rows.a, rows.b].map((side) => side.map(({ name }) => name));
  };
  const changed = async () => {
    later();
    act(() => api.topics.get("tournament:72:invalidation")!({ data: { resources: ["tournament.encounters"] } }));
    await flush();
  };

  beforeEach(() => {
    api.match.mockReset().mockImplementation(async (id: number) => parsed(id));
    api.encounters.mockReset().mockResolvedValue({ results: [] });
  });

  it("shows the players of the last map alone, and nobody until its log is read", async () => {
    api.encounter.mockResolvedValue(played([official(1, 3, 1)], [log(1)]));
    await show({ ...source(1), swapped: true }, ["series", "result"]);
    await flush();
    expect(names()).toEqual([["P12 of 901"], ["P11 of 901"]]);
    expect(drawn.data?.result).toMatchObject({ kind: "map", winner: "b", mvp: { name: "P12 of 901", side: "a" } });

    api.encounter.mockResolvedValue(played([official(1, 3, 1), official(2, 0, 2)], [log(1)]));
    await changed();
    expect(drawn.data?.result).toMatchObject({ game: { position: 2 }, winner: "a", mvp: null, stats: null });

    api.encounter.mockResolvedValue(played([official(1, 3, 1), official(2, 0, 2)], [log(1), log(2)]));
    await changed();
    await flush();
    expect(names()).toEqual([["P12 of 902"], ["P11 of 902"]]);
  });

  it("draws the result without players when their read hangs, and for a game that has no module", async () => {
    api.match.mockReturnValue(new Promise(() => {}));
    api.encounter.mockResolvedValue(played([official(1, 3, 1)], [log(1)]));
    await show(source(1), ["series", "result"]);
    expect(drawn.data?.result).toMatchObject({ winner: "a", score: { a: 3, b: 1 }, stats: null });

    api.match.mockClear();
    api.encounter.mockImplementation(async (id: number) => ({ ...played([official(1, 3, 1)], [log(1)]), id, discipline: "lol" }));
    await show(source(2), ["series", "result"]);
    expect(drawn.data).toMatchObject({ match: { encounterId: 2 }, result: { winner: "a", stats: null } });
    expect(api.match).not.toHaveBeenCalled();
  });

  it("reads nothing about players for a scene that shows no result", async () => {
    api.encounter.mockResolvedValue(played([official(1, 3, 1)], [log(1)]));
    await show(source(1), ["series"]);
    expect(drawn.data?.result).toBeNull();
    expect(api.match).not.toHaveBeenCalled();
  });

  it("names the champion as soon as the last other match of the bracket is over", async () => {
    api.stages = [{ id: 9, name: "Плей-офф", stage_type: "single_elimination", status: "live", is_published: true, order: 1 }];
    const row = (id: number, round: number, status: string) => ({ ...encounter(id), stage_id: 9, round, status });
    const stage = { stage_type: "single_elimination", name: "Плей-офф" };
    api.encounter.mockResolvedValue(played([], [], { stage_id: 9, stage, round: 2, status: "completed", teams: encounter(1, 3).teams }));
    api.encounters.mockResolvedValue({ results: [row(1, 2, "completed"), row(3, 1, "open")] });
    await show(source(1), ["series", "result"]);
    expect(drawn.data?.result).toMatchObject({ kind: "series", winner: "a", score: { a: 3, b: 0 } });

    api.encounters.mockResolvedValue({ results: [row(1, 2, "completed"), row(3, 1, "completed")] });
    await changed();
    expect(drawn.data?.result).toMatchObject({ kind: "champion", winner: "a" });
  });
});

describe("useHeldMatch", () => {
  const held = { state: null as ReceivedCastState | null };
  function Held({ state }: Readonly<{ state: ReceivedCastState }>) {
    const shown = useHeldMatch(state);
    return <output ref={() => void Object.assign(held, { state: shown })} />;
  }
  const hold = (tournamentId: number, encounterId: number | null, rest: Partial<ReceivedCastState> = {}) => {
    const state = { tournament_id: tournamentId, encounter_id: encounterId, marks: [], swapped: false, ...rest };
    act(() => root.render(<Held state={state as unknown as ReceivedCastState} />));
    return held.state;
  };

  it("keeps the ended match with its marks and sides until another one is on air", () => {
    const marks = [{ position: 1, team_id: 101 }];
    hold(72, 1, { marks, swapped: true });
    expect(hold(72, null)).toMatchObject({ encounter_id: 1, marks, swapped: true });
    expect(hold(72, 2)).toMatchObject({ encounter_id: 2, marks: [], swapped: false });
  });

  it("lets it go for good when the tournament changes, and holds nothing on a fresh page", () => {
    expect(hold(72, null)?.encounter_id).toBeNull();
    hold(72, 1);
    expect(hold(73, null)?.encounter_id).toBeNull();
    expect(hold(72, null)?.encounter_id).toBeNull();
  });
});

it("tells what each scene of the template reads", () => {
  const { match, rosters, bans, result, bracket, pause } = TEMPLATE_DOCUMENT.scenes;
  expect([match, rosters, bans, result, bracket, pause].map(castNeeds)).toEqual([
    ["series"],
    ["series", "rosters"],
    ["series"],
    ["series", "rosters", "result"],
    ["series", "bracket"],
    ["next"]
  ]);
});

it("counts the break by this computer's clock, however wrong it is", () => {
  const receivedAt = Date.parse("2026-01-01T11:52:30Z");
  const state = {
    workspace_id: 5,
    marks: [],
    server_time: "2026-01-01T12:00:00Z",
    pause_until: "2026-01-01T12:05:00Z",
    receivedAt
  } as unknown as ReceivedCastState;
  expect(castSourceOf(state).pauseUntil).toBe(receivedAt + 5 * 60_000);
});
