// @vitest-environment happy-dom
//
// The card a player acts from without looking for the right tab: it checks them in, keeps the dialog with the reason
// when the server refuses, and never withdraws an entry on a single press.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { ApiError } from "@/lib/api/error";
import { useAuthProfileStore } from "@/stores/auth-profile.store";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import type { Tournament } from "@/types/tournament.types";

import { TournamentNextStep } from "./NextStepCard";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getMyRegistration = vi.fn();
const checkInMyRegistration = vi.fn();
const withdrawMyRegistration = vi.fn();
vi.mock("@/services/registration.service", () => ({
  default: {
    getMyRegistration: (...args: unknown[]) => getMyRegistration(...args),
    checkInMyRegistration: (...args: unknown[]) => checkInMyRegistration(...args),
    withdrawMyRegistration: (...args: unknown[]) => withdrawMyRegistration(...args)
  }
}));
const getAllEncounters = vi.fn();
vi.mock("@/services/encounter.service", () => ({
  default: { getAll: (...args: unknown[]) => getAllEncounters(...args) }
}));
const getTeams = vi.fn();
vi.mock("@/services/team.service", () => ({
  default: { getAll: (...args: unknown[]) => getTeams(...args) }
}));

const COPY = en.registration.nextStep;

const tournament = {
  id: 88,
  workspace_id: 3,
  name: "Anak Cup",
  slug: "anak-cup",
  status: "live",
  stages: [],
  flow_nodes: [
    { id: 21, kind: "registration", name: "Sign-up", status: "check_in", config: { check_in: true }, schedule: [] },
    {
      id: 22,
      kind: "formation",
      name: "Teams",
      status: "draft",
      config: { mode: "balancer" },
      schedule: [],
      pool_registration_node_ids: [21]
    }
  ]
} as unknown as Tournament;

const formed = {
  ...tournament,
  flow_nodes: tournament.flow_nodes?.map((node) => ({
    ...node,
    status: node.kind === "registration" ? "closed" : "completed"
  }))
} as Tournament;

const entry = { id: 401, user_id: 7, registration_node_id: 21, status: "approved", checked_in: false };

/** Two days, each its own registration node. */
const days = (first: string, second: string) =>
  ({
    ...tournament,
    flow_nodes: [
      { id: 21, kind: "registration", name: "Day 1", status: first, config: { check_in: true }, schedule: [] },
      { id: 31, kind: "registration", name: "Day 2", status: second, config: { check_in: true }, schedule: [] }
    ]
  }) as unknown as Tournament;

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

beforeEach(() => {
  vi.clearAllMocks();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  getMyRegistration.mockResolvedValue(entry);
  useAuthProfileStore.setState({
    status: "authenticated",
    user: { id: 5, linkedPlayers: [] } as never,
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

async function settle() {
  for (let tick = 0; tick < 5; tick += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

async function mount(shown: Tournament = tournament) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <TournamentNextStep tournament={shown} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  await settle();
}

const dialog = () =>
  document.body.querySelector<HTMLElement>('[role="alertdialog"][data-state="open"]');

async function press(within: ParentNode | null, label: string) {
  const button = Array.from(within?.querySelectorAll("button") ?? []).find(
    (item) => item.textContent?.trim() === label
  );
  expect(button, label).toBeDefined();
  await act(async () => button?.click());
  await settle();
}

describe("the next-step card in check-in", () => {
  it("checks the player in and moves on to waiting for the teams", async () => {
    checkInMyRegistration.mockResolvedValue({ ...entry, checked_in: true });
    const teams = tournamentQueryKeys.registrationTeams(3, 88, 21);
    client.setQueryData(teams, { items: [] });
    await mount();
    await press(container, COPY.checkIn.action);
    await press(dialog(), en.common.checkIn);

    expect(checkInMyRegistration).toHaveBeenCalledWith(88, 21);
    expect(dialog()).toBeNull();
    expect(container.textContent).toContain(COPY.waitingTeams.title);
    // The team panel's "checked in" counts are another cache entry.
    expect(client.getQueryState(teams)?.isInvalidated).toBe(true);
  });

  it("keeps the dialog open with the reason of a refusal", async () => {
    checkInMyRegistration.mockRejectedValue(
      new ApiError(400, [{ code: "not_subscribed", msg: "An active subscription is required." }])
    );
    await mount();
    await press(container, COPY.checkIn.action);
    await press(dialog(), en.common.checkIn);

    expect(dialog()?.querySelector('[role="alert"]')?.textContent).toBe(
      en.admission.reason.not_subscribed
    );
    expect(container.textContent).toContain(COPY.checkIn.title);
  });

  it("asks before it withdraws, then leaves", async () => {
    withdrawMyRegistration.mockResolvedValue(undefined);
    const teams = tournamentQueryKeys.registrationTeams(3, 88, 21);
    client.setQueryData(teams, { items: [] });
    await mount();
    await press(container, COPY.checkIn.cantCome);
    expect(dialog()?.textContent).toContain(COPY.cantCome.description);
    expect(withdrawMyRegistration).not.toHaveBeenCalled();

    getMyRegistration.mockResolvedValue({ ...entry, status: "withdrawn" });
    await press(dialog(), COPY.cantCome.confirm);
    expect(withdrawMyRegistration).toHaveBeenCalledWith(88, 21);
    expect(container.textContent).toBe("");
    expect(client.getQueryState(teams)?.isInvalidated).toBe(true);
  });
});

describe("the next-step card with a registration per day", () => {
  it("closes an open withdrawal when the entry under it changes", async () => {
    await mount(days("check_in", "closed"));
    await press(container, COPY.checkIn.cantCome);
    expect(dialog()).not.toBeNull();

    await mount(days("closed", "check_in"));
    expect(container.textContent).toContain(COPY.checkIn.title);
    expect(dialog()).toBeNull();
  });

  it.each([{ status: "withdrawn" }, { checked_in: true }])(
    "checks in to the day that waits for the player, not to one that is done (%o)",
    async (first) => {
      getMyRegistration.mockImplementation((_id: number, node: number) =>
        Promise.resolve({ ...entry, registration_node_id: node, ...(node === 21 ? first : {}) })
      );
      checkInMyRegistration.mockResolvedValue({ ...entry, registration_node_id: 31, checked_in: true });
      await mount(days("check_in", "check_in"));
      await press(container, COPY.checkIn.action);
      await press(dialog(), en.common.checkIn);
      expect(checkInMyRegistration).toHaveBeenCalledWith(88, 31);
    }
  );
});

it("tells an incomplete entry what is missing in the organizer's words, or in ours without any", async () => {
  getMyRegistration.mockResolvedValue({ ...entry, status: "insufficient_data" });
  await mount();
  expect(container.textContent).toContain(COPY.incomplete.note);

  getMyRegistration.mockResolvedValue({ ...entry, status: "insufficient_data", status_reason: "Add your rank" });
  await act(async () => client.invalidateQueries());
  await settle();
  expect(container.textContent).toContain(COPY.incomplete.title);
  expect(container.textContent).toContain("Add your rank");
  expect(container.textContent).not.toContain(COPY.incomplete.note);
});

describe("the next-step card once the teams are formed", () => {
  const roster = (name: string) => ({ id: 1, name, players: [{ id: 9, user_id: 7, is_substitution: false }] });

  it("reads the rosters only for a player with no series yet", async () => {
    getMyRegistration.mockResolvedValue({ ...entry, checked_in: true });
    getAllEncounters.mockResolvedValue({ results: [] });
    getTeams.mockResolvedValue({ results: [roster("Alpha")] });
    await mount(formed);

    expect(container.textContent).toContain(COPY.team.title.replace("{team}", "Alpha"));
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/tournaments/anak-cup/teams");
  });

  it("opens the room of the team's match without asking for the rosters", async () => {
    getMyRegistration.mockResolvedValue({ ...entry, checked_in: true });
    getAllEncounters.mockResolvedValue({
      results: [
        {
          id: 501,
          round: 1,
          best_of: 3,
          stage_id: null,
          status: "open",
          is_live: true,
          teams: [
            { id: 1, slot: 1, team_id: 2, name: "Beta", score: 0, team: { id: 2, name: "Beta", players: [] } },
            { id: 2, slot: 2, team_id: 1, name: "Alpha", score: 0, team: roster("Alpha") }
          ]
        }
      ]
    });
    await mount(formed);

    expect(container.querySelector("h2")?.textContent).toBe("Alpha vs Beta");
    expect(container.textContent).toContain(COPY.match.live);
    expect(container.querySelector("a")?.getAttribute("href")).toBe("/tournaments/anak-cup/pregame/501");
    expect(getTeams).not.toHaveBeenCalled();
  });
});

it("asks for nothing and draws nothing for a guest", async () => {
  useAuthProfileStore.setState({ status: "anonymous", user: undefined, error: undefined });
  await mount();
  expect(getMyRegistration).not.toHaveBeenCalled();
  expect(container.textContent).toBe("");
});
