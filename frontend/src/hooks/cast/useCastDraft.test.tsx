// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import ru from "@/i18n/messages/ru.json";
import type { CastDraft } from "@/lib/cast/draft";

import { useCastDraft } from "./useCastDraft";

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const api = vi.hoisted(() => ({
  topics: new Map<string, (event: object) => void>(),
  confirmed: new Map<string, () => void>(),
  nodes: [] as object[],
  board: vi.fn(),
  card: vi.fn()
}));
vi.mock("@/services/realtime.service", () => ({
  realtimeClient: {
    subscribe: (topic: string, onEvent: (event: object) => void, onSubscribed: () => void) => {
      api.topics.set(topic, onEvent);
      api.confirmed.set(topic, onSubscribed);
      return () => api.topics.delete(topic);
    }
  }
}));
vi.mock("@/services/tournament.service", () => ({
  default: { getPublicOverview: async (id: number) => ({ id, flow_nodes: api.nodes }) }
}));
vi.mock("@/services/draft.service", () => ({ default: { getTournamentBoard: api.board } }));
vi.mock("@/services/user.service", () => ({ default: { getDraftCard: api.card } }));
vi.mock("@/services/encounter.service", () => ({ default: {} }));
vi.mock("@/services/discipline.service", () => ({ default: { metadata: async () => null } }));

const TOPIC = "draft:7:board";
const formation = (id: number, mode = "draft") => ({ id, kind: "formation", status: "forming", config: { mode } });
/** Players 1..4 go to teams 1 and 2 in turn; the first `made` of them are taken. */
const board = (made: number, last_event_id: number, session: object = {}) => ({
  session: { id: 7, status: "live", discipline: "overwatch", current_pick_id: made + 1, ...session },
  teams: [1, 2].map((id) => ({ id, name: `Team ${id}`, captain_user_id: 100 + id })),
  players: [1, 2, 3, 4].map((id) => ({ id, user_id: id, display: { name: `Player ${id}` }, effective_rank: null })),
  picks: [1, 2, 3, 4].map((id) => ({
    id,
    overall_no: id,
    round_no: 1,
    draft_team_id: id % 2 === 1 ? 1 : 2,
    status: id <= made ? "completed" : id === made + 1 ? "on_clock" : "upcoming",
    picked_player_id: id <= made ? id : null,
    target_role: null,
    target_rank_value: null,
    clock_expires_at: id === made + 1 ? "2026-01-01T12:00:00Z" : null
  })),
  current_pick: null,
  last_event_id
});
const event = (event_id: number, event_type: string, data: object) => ({
  event_id,
  event_type,
  data: { session_id: 7, ...data }
});
const picked = (event_id: number, id: number) =>
  event(event_id, "draft.pick_made", { pick_id: id, picked_player_id: id, draft_team_id: id % 2 === 1 ? 1 : 2 });

let client: QueryClient;
let root: Root;
const drawn: { draft: CastDraft | null; settled: boolean } = { draft: null, settled: false };

function Probe({ enabled = true }: Readonly<{ enabled?: boolean }>) {
  const read = useCastDraft({ enabled, workspaceId: 5, tournamentId: 72, clockOffset: 1000 });
  return <output ref={() => void Object.assign(drawn, read)} />;
}
const flush = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
async function show(enabled = true) {
  act(() =>
    root.render(
      <NextIntlClientProvider locale="ru" messages={ru} timeZone="UTC">
        <QueryClientProvider client={client}>
          <Probe enabled={enabled} />
        </QueryClientProvider>
      </NextIntlClientProvider>
    )
  );
  // The tournament, its draft, the cards: each asks for the next.
  for (let step = 0; step < 3; step += 1) await flush();
}
const hear = (...events: object[]) => act(() => events.forEach((each) => api.topics.get(TOPIC)!(each)));
const players = () => drawn.draft?.made.map((pick) => pick.player);

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  Object.assign(drawn, { draft: null, settled: false });
  api.topics.clear();
  api.nodes = [formation(3)];
  api.board.mockReset().mockResolvedValue(board(2, 10));
  api.card.mockReset().mockResolvedValue({ tournaments_won: 0, mvp_maps: 0, maps: 0, maps_won: 0, characters: [] });
  client = new QueryClient();
  root = createRoot(document.createElement("div"));
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
});

it("asks nothing for a tournament that does not draft, nor for a scene that does not show it", async () => {
  api.nodes = [formation(3, "balancer")];
  await show();
  expect(drawn).toEqual({ draft: null, settled: true });
  api.nodes = [formation(3)];
  client.clear();
  await show(false);
  expect(drawn).toEqual({ draft: null, settled: true });
  expect(api.board).not.toHaveBeenCalled();
});

it("has no draft, and holds nothing back, before the organizer makes one", async () => {
  api.board.mockResolvedValue(null);
  await show();
  expect(drawn).toEqual({ draft: null, settled: true });
  expect(api.board).toHaveBeenCalledTimes(1);
  expect(api.topics.size).toBe(0);
});

it("follows the running draft of a tournament with two of them", async () => {
  api.nodes = [formation(3), formation(4)];
  api.board.mockImplementation(async (_: number, node: number) =>
    node === 3 ? board(1, 10) : board(4, 90, { id: 8, status: "completed" })
  );
  await show();
  expect(drawn.draft).toMatchObject({ status: "picking", pick: 1, turn: { team: "Team 2" } });
  expect([...api.topics.keys()]).toEqual([TOPIC]);
});

it("shows a pick at once, and completes it when the player's card comes", async () => {
  await show();
  let answer = (_: unknown) => {};
  api.card.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  hear(picked(11, 3), event(12, "draft.pick_started", { pick_id: 4, clock_expires_at: "2026-01-01T12:05:00Z" }));
  expect(drawn.draft).toMatchObject({
    turn: { team: "Team 2", deadline: "2026-01-01T12:05:01.000Z" },
    made: [{ player: "Player 3", team: "Team 1", heroUrls: [], fact: null }, {}, {}]
  });
  expect(drawn.settled).toBe(true);

  const heroes = ["/a.png", "/b.png", "/c.png"].map((image_path) => ({ character: { image_path, attrs: {} } }));
  answer({ tournaments_won: 0, mvp_maps: 4, maps: 37, maps_won: 23, characters: heroes });
  await flush();
  expect(drawn.draft?.made[0]).toMatchObject({
    heroUrls: ["/a.png", "/b.png"],
    fact: "4 раза MVP карты, 23 победы на 37 картах"
  });
});

it("paints the team in the colour of its captain's hero, and shows a player nobody has a card of", async () => {
  api.card.mockImplementation((userId: number) =>
    userId > 100
      ? Promise.resolve({ characters: [{ character: { image_path: null, attrs: { color: `#0000${userId % 100}0` } } }] })
      : Promise.reject(new Error("down"))
  );
  await show();
  expect(drawn).toMatchObject({
    settled: true,
    draft: { made: [{ player: "Player 2", teamColor: "#000020", heroUrls: [], fact: null }, {}] }
  });
});

it("takes an undone pick off, and stops the clock", async () => {
  await show();
  hear(picked(11, 3));
  expect(players()).toEqual(["Player 3", "Player 2", "Player 1"]);
  api.board.mockResolvedValue(board(2, 12, { status: "paused" }));
  hear(event(12, "draft.rollback", { status: "paused" }));
  await flush();
  expect(players()).toEqual(["Player 2", "Player 1"]);
  expect(drawn.draft).toMatchObject({ status: "paused", turn: { team: "Team 1", deadline: null } });
});

it("keeps a pick that a slower read does not know yet", async () => {
  await show();
  let answer = (_: unknown) => {};
  api.board.mockImplementation(() => new Promise((resolve) => (answer = resolve)));
  act(() => api.confirmed.get(TOPIC)!());
  await flush();
  hear(picked(11, 3));
  answer(board(2, 10));
  await flush();
  expect(players()?.at(0)).toBe("Player 3");
});

it("reads the draft afresh after a reconnect, and keeps the old picture while that fails", async () => {
  await show();
  api.board.mockRejectedValue(new Error("down"));
  act(() => api.confirmed.get(TOPIC)!());
  await flush();
  expect(drawn).toMatchObject({ settled: true, draft: { made: [{ player: "Player 2" }, {}] } });

  // A second later: `readAfresh` merges the reads of one second.
  const now = performance.now.bind(performance);
  performance.now = () => now() + 1_000;
  api.board.mockResolvedValue(board(4, 20, { status: "completed" }));
  act(() => api.confirmed.get(TOPIC)!());
  await flush();
  expect(drawn.draft).toMatchObject({ status: "done", turn: null });
  expect(players()).toHaveLength(4);
});
