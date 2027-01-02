// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import type { Tournament, TournamentOdds } from "@/types/tournament.types";

import { OddsCard } from "./OddsCard";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const getOdds = vi.fn();
const NAMES = ["Alpha", "Beta", "Gamma", "Delta", "Eps", "Zeta", "Eta", "Theta", "Iota", "Kappa"];

vi.mock("@/services/tournament.service", () => ({
  default: { getOdds: (...args: unknown[]) => getOdds(...args) }
}));
vi.mock("@/services/team.service", () => ({
  default: {
    getAll: async () => ({
      results: NAMES.map((name, index) => ({ id: index + 1, name, image_url: null }))
    })
  }
}));

const TOURNAMENT = { id: 88, slug: "anak-cup", workspace_id: 3 } as Tournament;
type Row = TournamentOdds["teams"][number];

const live = (
  team_id: number,
  title: number,
  places: [number, number],
  start: number | null = 0.25
): Row => ({
  team_id,
  title,
  title_start: start,
  place_low: places[0],
  place_high: places[1],
  place: null
});
const decided = (team_id: number, title: number, place: number): Row => ({
  ...live(team_id, title, [place, place]),
  place
});
const final = (team_id: number, place: number, start: number | null): Row => ({
  team_id,
  title: null,
  title_start: start,
  place_low: null,
  place_high: null,
  place
});
const odds = (
  state: TournamentOdds["state"],
  teams: Row[] = [],
  steps: TournamentOdds["steps"] = []
): TournamentOdds => ({
  state,
  teams,
  updated_at: null,
  steps,
  turning_point: null
});

let container: HTMLDivElement;
let root: Root;
let client: QueryClient;

const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));

async function render(answer: TournamentOdds) {
  getOdds.mockResolvedValue(answer);
  await act(async () =>
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <OddsCard tournament={TOURNAMENT} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    )
  );
  await settle();
  await settle();
}

const heads = () => [...container.querySelectorAll("th")].map((node) => node.textContent);
const rows = () =>
  [...container.querySelectorAll("tbody tr")].map((row) =>
    [...row.querySelectorAll("td")].map((cell) => cell.textContent)
  );

beforeEach(() => {
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.clearAllMocks();
});

describe("OddsCard", () => {
  it("orders the teams by the title, then by the place, in whole percents", async () => {
    await render(
      odds("live", [
        live(1, 0.004, [6, 9]),
        live(2, 0.004, [3, 5], 0),
        live(3, 0.301, [1, 4]),
        live(4, 0.996, [1, 1], 0.5)
      ])
    );

    expect(heads()).toEqual(["Team", "Before the start", "Now", "Place"]);
    expect(rows()).toEqual([
      ["Delta", "50%", ">99%", "1"],
      ["Gamma", "25%", "30%", "1–4"],
      ["Beta", "<1%", "<1%", "3–5"],
      ["Alpha", "25%", "<1%", "6–9"]
    ]);
    expect(container.textContent).toContain("Updated after every series.");
  });

  it("names the place of a team whose place is certain instead of a chance", async () => {
    await render(odds("live", [decided(1, 0, 5), decided(2, 0, 3), decided(3, 1, 1)]));

    expect(rows().map((cells) => cells[2])).toEqual(["1st place", "Out, 3rd", "Out, 5th"]);
    expect(container.textContent).not.toContain("0%");
  });

  it("shows eight teams, then all of them", async () => {
    await render(
      odds(
        "live",
        NAMES.map((_, index) => live(index + 1, (10 - index) / 100, [1, 10]))
      )
    );
    expect(rows()).toHaveLength(8);

    const button = container.querySelector("button");
    expect(button?.textContent).toBe("Show all 10 teams");
    await act(async () => button?.click());
    expect(rows().map(([team]) => team)).toEqual(NAMES);
  });

  it("leaves the start out when none was stored", async () => {
    await render(odds("live", [live(1, 0.6, [1, 2], null), live(2, 0.4, [1, 2], null)]));
    expect(heads()).toEqual(["Team", "Now", "Place"]);
    expect(rows()[0]).toEqual(["Alpha", "60%", "1–2"]);
  });

  it.each([
    ["hidden", "Chances are hidden while predictions are open."],
    ["waiting", "Chances appear once the playoff teams are known."]
  ] as const)("says one line without a number while %s", async (state, line) => {
    await render(odds(state));
    expect(container.textContent).toBe(`Team chances${line}`);
  });

  it("draws nothing without odds", async () => {
    await render(odds("none"));
    expect(container.textContent).toBe("");
  });

  it("orders a finished tournament by the final place", async () => {
    await render(odds("finished", [final(2, 3, null), final(3, 1, 0.12), final(1, 2, 0.995)]));

    expect(container.textContent).toContain("Chances before the start");
    expect(heads()).toEqual(["Place", "Team", "Title chance"]);
    expect(rows()).toEqual([
      ["1", "Gamma", "12%"],
      ["2", "Alpha", ">99%"],
      ["3", "Beta", "—"]
    ]);
    expect(container.textContent).not.toContain("Updated after every series.");
  });

  it("draws the line from two points on, and a finished block is then about more than the start", async () => {
    const start = { encounter_ids: [], title: { "1": 0.5, "2": 0.5 } };
    const end = { encounter_ids: [7], title: { "1": 1, "2": 0 } };
    await render(odds("finished", [final(1, 1, 0.5), final(2, 2, 0.5)], [start]));
    expect(container.querySelector("figure")).toBeNull();
    expect(container.textContent).toContain("Chances before the start");

    await act(async () => root.render(null));
    await render(odds("finished", [final(1, 1, 0.5), final(2, 2, 0.5)], [start, end]));
    expect(container.querySelector("figure")?.textContent).toContain(
      "Title chance by series played"
    );
    expect(container.textContent).toContain("Team chances");
    expect(heads()).toEqual(["Place", "Team", "Before the start"]);
  });

  it("shows the table alone for an older server that sends no steps", async () => {
    const { state, teams, updated_at } = odds("live", [live(1, 0.6, [1, 2]), live(2, 0.4, [1, 2])]);
    await render({ state, teams, updated_at } as TournamentOdds);
    expect(rows()).toHaveLength(2);
    expect(container.querySelector("figure")).toBeNull();
  });

  it("drops the numbers when a prediction opens, even if the new read fails", async () => {
    await render(odds("live", [live(1, 0.6, [1, 2]), live(2, 0.4, [1, 2])]));
    expect(container.textContent).toContain("60%");

    getOdds.mockRejectedValue(new Error("down"));
    await act(async () => client.invalidateQueries({ queryKey: tournamentQueryKeys.odds(88) }));
    await settle();
    expect(container.textContent).toBe("");
  });

  it("keeps no copy for the next visit", async () => {
    await render(odds("live", [live(1, 0.6, [1, 2]), live(2, 0.4, [1, 2])]));
    await act(async () => root.render(null));
    await settle();
    expect(client.getQueryData(tournamentQueryKeys.odds(88))).toBeUndefined();
  });
});
