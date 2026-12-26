// @vitest-environment happy-dom
//
// The home's own line: at most two next steps over the matches, the deadline first, and a match told by a card is not
// told again by the first cell under it.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { useAuthProfileStore } from "@/stores/auth-profile.store";

import { MyPanel } from "./MyPanel";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getActive = vi.fn();
vi.mock("@/services/tournament.service", () => ({
  default: { getActive: (...args: unknown[]) => getActive(...args) }
}));
const getMyRegistration = vi.fn();
vi.mock("@/services/registration.service", () => ({
  default: { getMyRegistration: (...args: unknown[]) => getMyRegistration(...args) }
}));
const getAll = vi.fn();
vi.mock("@/services/encounter.service", () => ({
  default: { getAll: (...args: unknown[]) => getAll(...args) }
}));
vi.mock("@/components/ui/sidebar", () => ({ useSidebar: () => ({ state: "expanded" }) }));
vi.mock("@/hooks/useFavoritePlayers", () => ({ useFavoritePlayers: () => ({ favoritePlayers: [] }) }));
vi.mock("next/navigation", () => ({ usePathname: () => "/" }));

const COPY = en.registration.nextStep;
const PLAYER_ID = 7;

const tournament = (id: number, node: string, formation: string) => ({
  id,
  workspace_id: 3,
  name: `Cup ${id}`,
  slug: `cup-${id}`,
  status: "live",
  start_date: "2026-12-26T10:00:00Z",
  stages: [],
  flow_nodes: [
    { id: id * 10, kind: "registration", name: "Sign-up", status: node, config: { check_in: true }, schedule: [] },
    {
      id: id * 10 + 1,
      kind: "formation",
      name: "Teams",
      status: formation,
      config: { mode: "balancer" },
      schedule: [],
      pool_registration_node_ids: [id * 10]
    }
  ]
});
const WAITING = tournament(1, "open", "draft");
const PLAYING = tournament(2, "closed", "completed");
const CHECK_IN = tournament(3, "check_in", "draft");

const encounter = (id: number, opponent: string) => ({
  id,
  round: 1,
  best_of: 3,
  stage_id: null,
  status: "open",
  is_live: false,
  scheduled_at: null,
  teams: [
    {
      id: id * 10,
      slot: 1,
      team_id: 1,
      name: "Alpha",
      score: 0,
      team: { id: 1, name: "Alpha", players: [{ id: 9, user_id: PLAYER_ID, is_substitution: false }] }
    },
    { id: id * 10 + 1, slot: 2, team_id: 2, name: opponent, score: 0, team: null }
  ]
});

let container: HTMLDivElement;
let root: Root;
let upcoming: ReturnType<typeof encounter>[];

beforeEach(() => {
  vi.clearAllMocks();
  upcoming = [encounter(501, "Beta"), encounter(777, "Gamma")];
  getActive.mockResolvedValue({ results: [WAITING, PLAYING, CHECK_IN] });
  getMyRegistration.mockImplementation((id: number) =>
    Promise.resolve({ id, user_id: PLAYER_ID, status: "approved", checked_in: id === PLAYING.id })
  );
  getAll.mockImplementation((...args: unknown[]) => {
    const filters = args[7] as { status?: string };
    if (args[2] === PLAYING.id) return Promise.resolve({ results: [encounter(501, "Beta")] });
    return Promise.resolve({ results: filters.status === "upcoming" ? upcoming : [] });
  });
  const player = { playerId: PLAYER_ID };
  useAuthProfileStore.setState({
    status: "authenticated",
    user: { id: 5, linkedPlayers: [player], primaryLinkedPlayer: player } as never,
    error: undefined
  });
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <MyPanel />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  for (let tick = 0; tick < 6; tick += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

const cards = () => Array.from(container.querySelectorAll("h3"), (title) => title.textContent);
const firstCell = () => container.querySelector("ul.grid > li");

it("shows two steps at most: the check-in, then the match", async () => {
  await mount();
  expect(cards()).toEqual([COPY.checkIn.title, "Alpha vs Beta"]);
});

it("gives the first cell the next match no card shows", async () => {
  await mount();
  expect(firstCell()?.textContent).toContain("Gamma");
});

it("says there is no other match when the card holds the only one", async () => {
  upcoming = [encounter(501, "Beta")];
  await mount();
  expect(firstCell()?.textContent).toBe(en.nav.app.noOther);
});

it("keeps the cell as it was for a player with no step", async () => {
  getMyRegistration.mockResolvedValue(null);
  await mount();
  expect(cards()).toEqual([]);
  expect(firstCell()?.textContent).toContain("Beta");
});

it("asks a guest's page for nothing", async () => {
  useAuthProfileStore.setState({ status: "anonymous", user: undefined, error: undefined });
  await mount();
  expect(container.textContent).toBe("");
  expect(getActive).not.toHaveBeenCalled();
  expect(getMyRegistration).not.toHaveBeenCalled();
});
