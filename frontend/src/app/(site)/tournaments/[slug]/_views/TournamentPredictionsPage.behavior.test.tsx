// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { tournamentStandingsQueryOptions } from "@/lib/tournament/standings-query";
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
const getStandings = vi.fn();
let search = "";
/** By team: the final places of Alpha, Beta and Gamma in the standings. */
let placements: number[] = [];

vi.mock("@/services/tournament.service", () => ({
  default: {
    getPredictions: (...args: unknown[]) => getPredictions(...args),
    getStandings: (...args: unknown[]) => getStandings(...args),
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
        image_url: null,
        // As read before the last result: a result does not refresh the teams.
        placement: index + 1
      }))
    })
  }
}));
vi.mock("next/navigation", () => ({
  usePathname: () => "/tournaments/anak-cup/predictions",
  useSearchParams: () => new URLSearchParams(search),
  useRouter: () => ({ replace: () => {}, prefetch: () => {} })
}));

const TOURNAMENT = {
  id: 88,
  slug: "anak-cup",
  workspace_id: 3,
  stages: [] as unknown
} as Tournament;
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
  ],
  second: null
};
/** The second prediction before anybody made one. */
const SECOND = {
  state: "open" as const,
  places: 2,
  team_ids: [1, 2],
  total: 0,
  mine: null,
  shares: null
};

let container: HTMLDivElement;
let root: Root;

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

const newClient = () => new QueryClient({ defaultOptions: { queries: { retry: false } } });

async function render(tournament = TOURNAMENT, client = newClient()) {
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <TournamentPredictionsPage tournament={tournament} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    )
  );
  await settle();
  await settle();
}

/** The page opened anew. */
async function reload() {
  await act(async () => root.unmount());
  root = createRoot(container);
  await render();
}

/** What each step says: who stands on it, their share and how many people that is. */
const steps = () =>
  [...(container.querySelector("ol")?.children ?? [])].map((step) => step.textContent);
/** The rows of a list of people, as a reader sees them. */
const people = (label: string) =>
  [...container.querySelectorAll(`ol[aria-label="${label}"] > li`)].map((row) => {
    const copy = row.cloneNode(true) as Element;
    copy.querySelectorAll(".sr-only").forEach((node) => node.remove());
    return copy.textContent;
  });

beforeEach(() => {
  search = "";
  placements = [];
  getStandings.mockImplementation(async () =>
    placements.map((overall_position, index) => ({ team_id: index + 1, overall_position }))
  );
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
  it("keeps votes and other people's picks back while predictions are open, and leads to the form", async () => {
    getPredictions.mockResolvedValue({ ...CLOSED, state: "open", shares: null });
    await render();

    expect(container.textContent).toContain("4 predictions");
    expect(container.textContent).toContain("The votes open once you make your own prediction.");
    expect(container.textContent).toContain("Other people's predictions open when the first match");
    expect(container.textContent).not.toContain("%");
    expect(getPredictionLeaderboard).not.toHaveBeenCalled();
    const form = [...container.querySelectorAll("a")].find(
      (link) => link.textContent === "Make a prediction"
    );
    expect(form?.getAttribute("href")).toBe("/tournaments/anak-cup");
  });

  it("shows the votes and one's own picks, nobody else's, to whoever has predicted", async () => {
    getPredictions.mockResolvedValue({
      ...CLOSED,
      state: "open",
      mine: {
        points: null,
        rank: null,
        people: null,
        picks: [
          { place: 1, team_id: 3, points: null },
          { place: 2, team_id: 1, points: null }
        ]
      }
    });
    await render();

    expect(steps()).toEqual([expect.stringContaining("Alpha75%"), expect.stringContaining("Beta")]);
    expect(container.textContent).toMatch(
      /My prediction.*Gamma.*Alpha.*Other people's predictions/
    );
    expect(container.textContent).not.toContain("Make a prediction");
    expect(getPredictionLeaderboard).not.toHaveBeenCalled();
  });

  it("stands the most voted teams on the podium and lists picks without a rank until the tournament is over", async () => {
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
          ],
          second_picks: []
        }
      ])
    );
    await render();

    expect(container.textContent).toContain("Predicted podium");
    expect(steps()).toEqual(["1st placeAlpha75%3 votes1", "2nd placeBeta100%4 votes2"]);
    expect(container.querySelector('ul[aria-label="Other votes for 1st place"]')?.textContent).toBe(
      "Beta25%"
    );
    expect(container.querySelector(".lucide-crown")).toBeNull();
    expect(people("Tournament predictions")).toEqual(["ann1Alpha2Beta"]);
  });

  it("says that predictions open again before the playoff, with or without a first one", async () => {
    const second = { ...SECOND, state: "expected" as const, places: 0, team_ids: [] };
    getPredictions.mockResolvedValue({ ...CLOSED, second });
    getPredictionLeaderboard.mockResolvedValue(page([]));
    await render();
    expect(container.textContent).toMatch(/Predictions will open again.*Predicted podium/);

    getPredictions.mockResolvedValue({ ...CLOSED, total: 0, shares: [], second });
    await reload();
    expect(container.textContent).toMatch(/No predictions.*Predictions will open again/);
  });

  it("offers the second prediction above the first one's votes, or alone", async () => {
    getPredictions.mockResolvedValue({ ...CLOSED, second: SECOND });
    getPredictionLeaderboard.mockResolvedValue(page([]));
    await render();
    expect(container.textContent).toMatch(
      /The playoff teams are known.*Sign in to predict.*Predicted podium/
    );

    getPredictions.mockResolvedValue({ ...CLOSED, total: 0, shares: [], second: SECOND });
    await reload();
    expect(container.textContent).toContain("Sign in to predict");
    expect(container.textContent).not.toContain("Predicted podium");
  });

  it("lists both predictions of a person once the second is closed", async () => {
    getPredictions.mockResolvedValue({
      ...CLOSED,
      second: { ...SECOND, state: "closed", total: 1 }
    });
    getPredictionLeaderboard.mockResolvedValue(
      page([
        {
          rank: null,
          person: person("ann"),
          points: null,
          picks: [{ place: 1, team_id: 1, points: null }],
          second_picks: [{ place: 1, team_id: 2, points: null }]
        }
      ])
    );
    await render();
    expect(people("Tournament predictions")).toEqual(["ann1AlphaSecond prediction1Beta"]);
  });

  it("puts no share on a step nobody stands on", async () => {
    const everyone = [1, 2].map((place) => ({ place, team_id: 1, count: 4 }));
    getPredictions.mockResolvedValue({ ...CLOSED, shares: everyone });
    getPredictionLeaderboard.mockResolvedValue(page([]));
    await render();

    expect(steps()).toEqual(["1st placeAlpha100%4 votes1", "2nd place—2"]);
    expect(container.querySelector('ul[aria-label="Other votes for 2nd place"]')?.textContent).toBe(
      "Alpha100%"
    );
  });

  it("folds a long tail of teams into one line, but never a single team", async () => {
    const tail = (length: number) => ({
      ...CLOSED,
      places: 1,
      total: 40,
      shares: Array.from({ length }, (_, index) => ({
        place: 1,
        team_id: index + 1,
        count: length - index
      }))
    });
    const lines = () =>
      [...container.querySelectorAll('ul[aria-label="Other votes for 1st place"] > li')].map(
        (row) => row.textContent
      );
    getPredictionLeaderboard.mockResolvedValue(page([]));

    getPredictions.mockResolvedValue(tail(7));
    await render();
    expect(lines()).toHaveLength(6);
    expect(lines().join()).not.toContain("more team");

    await act(async () => root.unmount());
    root = createRoot(container);
    getPredictions.mockResolvedValue(tail(8));
    await render();
    expect(lines()).toHaveLength(6);
    // Two teams with 2 and 1 votes of 40.
    expect(lines().at(-1)).toBe("2 more teams8%");
  });

  it("stands the real winners once it is over, with how many people guessed them", async () => {
    placements = [2, 1, 3];
    getPredictions.mockResolvedValue({ ...CLOSED, state: "finished" });
    getPredictionLeaderboard.mockResolvedValue(page([]));
    await render();

    expect(container.textContent).toContain("Final podium");
    expect(steps()).toEqual([
      "1st placeBeta25%guessed by 1 of 41",
      "2nd placeAlpha0%nobody guessed2"
    ]);
    expect(container.querySelector(".lucide-crown")).not.toBeNull();
  });

  it("names a winner the cached teams lack", async () => {
    getStandings.mockResolvedValue([
      { team_id: 1, overall_position: 1 },
      { team_id: 2, overall_position: 2 },
      { team_id: 4, overall_position: 2, team: { id: 4, name: "Delta", image_url: null } }
    ]);
    getPredictions.mockResolvedValue({ ...CLOSED, state: "finished", team_ids: [1, 2, 3, 4] });
    getPredictionLeaderboard.mockResolvedValue(page([]));
    await render();

    expect(steps()[1]).toBe("2nd placeBeta, Delta100%guessed by 4 of 42");
  });

  it("keeps the predicted podium after a tournament whose places the page cannot read", async () => {
    getPredictions.mockResolvedValue({ ...CLOSED, state: "finished" });
    getPredictionLeaderboard.mockResolvedValue(page([]));
    await render();

    expect(container.textContent).toContain("Predicted podium");
    expect(steps()[0]).toContain("Alpha75%");
    expect(container.querySelector(".lucide-crown")).toBeNull();
  });

  it("keeps the predicted podium where a final table gave the places", async () => {
    placements = [2, 1, 3];
    getPredictions.mockResolvedValue({ ...CLOSED, state: "finished" });
    getPredictionLeaderboard.mockResolvedValue(page([]));
    await render({ ...TOURNAMENT, flow_nodes: [{ kind: "leaderboard" }] } as Tournament);

    expect(container.textContent).toContain("Predicted podium");
    expect(getStandings).not.toHaveBeenCalled();
  });

  it.each([
    ["closed", false],
    ["finished", true]
  ] as const)(
    "reports the overview's failed read of the places only when it needs them: %s",
    async (state, reported) => {
      getStandings.mockRejectedValue(new Error("down"));
      const client = newClient();
      await client.prefetchQuery(tournamentStandingsQueryOptions(TOURNAMENT));
      getPredictions.mockResolvedValue({ ...CLOSED, state });
      getPredictionLeaderboard.mockResolvedValue(page([]));
      await render(TOURNAMENT, client);

      expect(container.textContent).toContain("Predicted podium");
      expect(
        container.textContent?.includes(en.tournamentDetail.pageState.refreshError.title)
      ).toBe(reported);
    }
  );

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

    expect(people("Tournament predictions")).toEqual([
      "1ann8 points1Alpha+5",
      "1bob8 points1Alpha+5",
      "3cat1 point1Alpha"
    ]);
  });

  it("opens the community's all-time list from the URL without needing this tournament's predictions", async () => {
    search = "tab=all";
    getPredictions.mockRejectedValue(new Error("down"));
    getWorkspacePredictionLeaderboard.mockResolvedValue(
      page([
        { rank: 1, person: person("ann"), points: 21, tournaments: 3, champions: 2 },
        { rank: 2, person: person("bob"), points: 1, tournaments: 1, champions: 0 }
      ])
    );
    await render();

    expect(getWorkspacePredictionLeaderboard).toHaveBeenCalledWith(3, 1, 20);
    expect(people("All-time predictions")).toEqual([
      "1ann21 points3 tournaments · 2 champions guessed",
      "2bob1 point1 tournament"
    ]);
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
