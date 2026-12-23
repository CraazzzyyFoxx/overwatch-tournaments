// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { useAuthProfileStore } from "@/stores/auth-profile.store";
import type { Tournament, TournamentPredictions } from "@/types/tournament.types";

import TournamentPredictionsPage from "./TournamentPredictionsPage";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getPredictions = vi.fn();
const getPredictionLeaderboard = vi.fn();
const getWorkspacePredictionLeaderboard = vi.fn();
let search = "";

vi.mock("@/services/tournament.service", () => ({
  default: {
    getPredictions: (...args: unknown[]) => getPredictions(...args),
    getPredictionLeaderboard: (...args: unknown[]) => getPredictionLeaderboard(...args),
    getWorkspacePredictionLeaderboard: (...args: unknown[]) =>
      getWorkspacePredictionLeaderboard(...args)
  }
}));
vi.mock("@/services/team.service", () => ({
  default: {
    getAll: async () => ({
      results: ["Alpha", "Beta", "Gamma"].map((name, index) => ({
        id: index + 1,
        name,
        image_url: null
      }))
    })
  }
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/tournaments/anak-cup/predictions",
  useSearchParams: () => new URLSearchParams(search),
  useRouter: () => ({ replace: () => {}, prefetch: () => {} })
}));

const TOURNAMENT = { id: 88, slug: "anak-cup", workspace_id: 3 } as Tournament;
const person = (name: string) => ({ name, tag: null, canonical: null, snapshot: null });
const page = (results: unknown[]) => ({ page: 1, per_page: 20, total: results.length, results });

const CLOSED: TournamentPredictions = {
  state: "closed",
  places: 2,
  team_ids: [1, 2, 3],
  total: 4,
  mine: null,
  shares: [
    { place: 1, team_id: 2, count: 1 },
    { place: 1, team_id: 1, count: 3 },
    { place: 2, team_id: 2, count: 4 }
  ]
};

let container: HTMLDivElement;
let root: Root;

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

async function render() {
  await act(async () =>
    root.render(
      <QueryClientProvider
        client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}
      >
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <TournamentPredictionsPage tournament={TOURNAMENT} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    )
  );
  await settle();
  await settle();
}

const cells = () =>
  [...container.querySelectorAll("tbody tr")].map((row) =>
    [...row.querySelectorAll("td")].map((cell) => cell.textContent)
  );

beforeEach(() => {
  search = "";
  useAuthProfileStore.setState({ status: "anonymous", user: undefined });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("TournamentPredictionsPage", () => {
  it("keeps votes and other people's picks back while predictions are open", async () => {
    getPredictions.mockResolvedValue({ ...CLOSED, state: "open", shares: null });
    await render();

    expect(container.textContent).toContain("4 predictions");
    expect(container.textContent).toContain("The votes open once you make your own prediction.");
    expect(container.textContent).toContain("The table is still hidden");
    expect(container.textContent).not.toContain("%");
    expect(getPredictionLeaderboard).not.toHaveBeenCalled();
  });

  it("orders each place's votes and lists picks without a rank until the tournament is over", async () => {
    getPredictions.mockResolvedValue(CLOSED);
    getPredictionLeaderboard.mockResolvedValue(
      page([
        {
          rank: null,
          person: person("ann"),
          points: null,
          picks: [
            { place: 1, team_id: 1, points: null },
            { place: 2, team_id: 2, points: null }
          ]
        }
      ])
    );
    await render();

    const [first] = container.querySelectorAll("section section ul");
    expect([...first.children].map((row) => row.textContent)).toEqual(["Alpha75%", "Beta25%"]);
    expect(cells()).toEqual([["ann", "Alpha", "Beta"]]);
  });

  it("prints shared ranks as the server gave them", async () => {
    getPredictions.mockResolvedValue({ ...CLOSED, state: "finished" });
    getPredictionLeaderboard.mockResolvedValue(
      page(
        (
          [
            [1, "ann", 8],
            [1, "bob", 8],
            [3, "cat", 1]
          ] as const
        ).map(([rank, name, points]) => ({
          rank,
          person: person(name),
          points,
          picks: [{ place: 1, team_id: 1, points: points === 8 ? 5 : 0 }]
        }))
      )
    );
    await render();

    expect(cells().map((row) => row.slice(0, 4))).toEqual([
      ["1", "ann", "8", "Alpha+5"],
      ["1", "bob", "8", "Alpha+5"],
      ["3", "cat", "1", "Alpha0"]
    ]);
  });

  it("opens the community's all-time table from the URL without needing this tournament's predictions", async () => {
    search = "tab=all";
    getPredictions.mockRejectedValue(new Error("down"));
    getWorkspacePredictionLeaderboard.mockResolvedValue(
      page([{ rank: 1, person: person("ann"), points: 21, tournaments: 3, champions: 2 }])
    );
    await render();

    expect(getWorkspacePredictionLeaderboard).toHaveBeenCalledWith(3, 1, 20);
    expect(cells()).toEqual([["1", "ann", "21", "3", "2"]]);
  });

  it("tells a failed read from an empty tournament", async () => {
    getPredictions.mockRejectedValue(new Error("down"));
    await render();
    expect(container.textContent).toContain("Try again");

    await act(async () => root.unmount());
    root = createRoot(container);
    getPredictions.mockResolvedValue({ ...CLOSED, state: "unavailable", total: 0, shares: null });
    await render();
    expect(container.textContent).toContain("No predictions");
  });
});
