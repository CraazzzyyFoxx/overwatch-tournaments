// @vitest-environment happy-dom
//
// The wizard's pool is read once for every step. The pool step draws a failed read in place of its numbers; the later
// steps, which a ready draft opens on, have to say it too, or an empty captain picker reads as an empty pool.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type { RosterShape } from "@/lib/roster/shape";
import type { DraftBoard } from "@/types/draft.types";

import { DraftSetupWizard } from "./DraftSetupWizard";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const listRegistrations = vi.fn();
vi.mock("@/services/balancer-admin.service", () => ({
  default: { listRegistrations: (...args: unknown[]) => listRegistrations(...args) }
}));
vi.mock("@/services/draft.service", () => ({ default: { getFeasibility: async () => ({ is_feasible: true }) } }));
vi.mock("@/services/admin.service", () => ({ default: { listPlayerStandings: async () => [] } }));
vi.mock("@/hooks/useCurrentWorkspace", () => ({ useDivisionGrid: () => ({ tiers: [] }) }));
vi.mock("@/hooks/useDisciplineMetadata", () => ({ useDisciplineMetadata: () => ({ data: undefined }) }));
vi.mock("../../hubQueries", () => ({ useHubTournamentQuery: () => ({ data: undefined }) }));

const SHAPE: RosterShape = {
  slots: { flex: 5 },
  team_size: 5,
  flex_slots: 5,
  has_role_slots: false,
  draft_rounds: 4,
  source: "tournament"
};
const BOARD = {
  session: { id: 3, status: "ready", version: 1, format: "snake", rounds: 4, settings: { team_count: 2 }, roster_shape: SHAPE },
  teams: [],
  players: [],
  picks: []
} as unknown as DraftBoard;

let container: HTMLDivElement;
let root: Root;

async function settle() {
  for (let turn = 0; turn < 4; turn += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

beforeEach(() => {
  listRegistrations.mockReset();
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

it("says a failed pool read on the ready step and on the captains a reseed opens", async () => {
  // Newest node first: its entries stay in the cache under a failed refetch, the older node has nothing to show.
  listRegistrations.mockImplementation(async (_tournamentId: number, nodeId: number) => {
    if (nodeId === 5) throw new Error("Node 5 is down");
    return [];
  });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <DraftSetupWizard
            tournamentId={64}
            formationNodeId={9}
            registrationNodeIds={[4, 5]}
            board={BOARD}
            rosterShape={SHAPE}
          />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  await settle();
  const said = () => container.querySelector('[role="alert"]')?.textContent;
  expect(said()).toContain(en.draftAdmin.poolLoadFailed);
  expect(said()).toContain("Node 5 is down");

  // Now the first node's refetch fails too, over the entries it already has: the empty one is still the reason.
  listRegistrations.mockImplementation(async (_tournamentId: number, nodeId: number) => {
    throw new Error(`Node ${nodeId} is down`);
  });
  await act(async () => client.refetchQueries());
  await settle();
  expect(said()).toContain("Node 5 is down");

  const reseed = [...container.querySelectorAll("button")].find((button) =>
    button.textContent?.includes(en.draftAdmin.editSetup)
  );
  await act(async () => reseed!.click());
  expect(container.querySelector("h2")?.textContent).toBe(en.draftAdmin.stepTitles.captains);
  expect(said()).toContain("Node 5 is down");
});
