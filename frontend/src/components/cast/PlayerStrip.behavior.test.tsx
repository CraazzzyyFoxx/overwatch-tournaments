// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import type { CastSource } from "@/hooks/cast/useCastData";
import ru from "@/i18n/messages/ru.json";

import { PlayerStrip } from "./PlayerStrip";

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const page = vi.hoisted(() => ({
  topics: new Map<string, (event: { data: unknown }) => void>(),
  getAll: vi.fn(),
  source: null as unknown,
  /** The match `useCastData` has ready; it keeps the old one while another is read. */
  match: null as object | null
}));
vi.mock("@/services/realtime.service", () => ({
  realtimeClient: {
    subscribe: (topic: string, onEvent: (event: { data: unknown }) => void) => {
      page.topics.set(topic, onEvent);
      return () => page.topics.delete(topic);
    }
  }
}));
vi.mock("@/services/encounter.service", () => ({ default: { getAll: page.getAll } }));
vi.mock("@/hooks/cast/useCastData", async (original) => ({
  ...(await original<object>()),
  useCastData: (source: unknown) => {
    page.source = source;
    return { data: { match: page.match } };
  }
}));

const seat = (slot: number, userId: number, score = 0) => ({
  id: slot,
  slot,
  score,
  name: `Team ${slot}`,
  team: { name: `Team ${slot}`, players: [userId, userId + 100].map((user_id) => ({ user_id })) }
});
const series = (fields: object = {}) => ({
  id: 1,
  workspace_id: 5,
  tournament_id: 72,
  status: "open",
  is_live: false,
  round: 2,
  started_at: null,
  scheduled_at: null,
  ended_at: null,
  confirmed_at: null,
  current_map_index: null,
  tournament: { name: "Winter", status: "live" },
  teams: [seat(1, 8, 1), seat(2, 7, 3)],
  ...fields
});
const details = (encounterId: number) => ({
  encounterId,
  round: "Финал",
  score: { a: 2, b: 0 },
  games: [
    { position: 1, state: "done", mapName: "Old" },
    { position: 2, state: "current", mapName: "Test Map" }
  ]
});
/** What the server answers to each of the three reads. */
const answer = (status: "live" | "upcoming" | "completed", ...results: object[]) =>
  page.getAll.mockImplementation(async (...args: unknown[]) => ({
    results: (args[7] as { status: string }).status === status ? results : []
  }));

let client: QueryClient;
let host: HTMLElement;
let root: Root;
const flush = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 20))));
const words = () => [...host.querySelectorAll("span")].map((span) => span.textContent?.replaceAll("\u2060", ""));
async function open() {
  act(() =>
    root.render(
      <NextIntlClientProvider locale="ru" messages={ru} timeZone="UTC">
        <QueryClientProvider client={client}>
          <PlayerStrip playerId={7} />
        </QueryClientProvider>
      </NextIntlClientProvider>
    )
  );
  // The first read may be slow to land on a busy machine.
  await act(() => vi.waitUntil(() => client.isFetching() === 0));
  await flush();
}
const changed = async () => {
  // A second after the last one: `readAfresh` merges the events of one second.
  const now = performance.now.bind(performance);
  performance.now = () => now() + 1_000;
  act(() => page.topics.get("tournament:72:invalidation")!({ data: { resources: ["tournament.encounters"] } }));
  await flush();
};

beforeEach(() => {
  Object.defineProperty(document, "fonts", {
    configurable: true,
    value: Object.assign(new EventTarget(), { ready: Promise.resolve() })
  });
  page.topics.clear();
  page.getAll.mockReset();
  Object.assign(page, { source: null, match: details(1) });
  client = new QueryClient();
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  client.clear();
});

it("draws the live series with the player's team on the left and the map in play", async () => {
  answer("live", series({ status: "pending", is_live: true }));
  await open();
  expect(words()).toEqual(["Team 2", "Team 1", "2 : 0", "Winter · Финал · Карта 2, Test Map"]);
  expect(page.source as CastSource).toMatchObject({ workspaceId: 5, tournamentId: 72, encounterId: 1, swapped: true });
  expect(page.getAll.mock.calls[0][7]).toMatchObject({ player_id: 7 });
});

it("draws the next series with its time, or without one", async () => {
  const today = new Date().toISOString().slice(0, 10);
  answer("upcoming", series({ scheduled_at: `${today}T19:30:00Z` }));
  await open();
  expect(words()).toEqual(["Team 2", "Team 1", "Дальше", "19:30", "Winter · Финал"]);
  answer("upcoming", series({ teams: [seat(1, 7)] }));
  page.match = null;
  await changed();
  expect(words().slice(0, 3)).toEqual(["Team 1", "TBD", "Дальше"]);
});

it("draws the final score of a series that has just ended", async () => {
  answer("completed", series({ status: "completed", confirmed_at: new Date().toISOString() }));
  await open();
  expect(words()).toEqual(["Team 2", "Team 1", "Итог", "3 : 1", "Winter · Финал"]);
});

it("draws nothing without a series", async () => {
  answer("live");
  await open();
  expect(host.innerHTML).toBe("");
});

it("keeps the picture while a read fails or the next match is not ready", async () => {
  answer("live", series({ status: "pending", is_live: true }));
  await open();
  const before = words();
  page.getAll.mockRejectedValue(new Error("down"));
  await changed();
  expect(words()).toEqual(before);

  answer("upcoming", series({ id: 2, teams: [seat(1, 7), seat(2, 9)] }));
  await changed();
  expect(words()).toEqual(before);
  page.match = details(2);
  await changed();
  expect(words().slice(0, 3)).toEqual(["Team 1", "Team 2", "Дальше"]);
});
