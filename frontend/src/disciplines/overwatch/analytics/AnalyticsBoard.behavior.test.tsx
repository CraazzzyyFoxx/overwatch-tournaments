// @vitest-environment happy-dom
//
// Overwatch's analytics board (the `analytics` slot), fed the real captured analytics-service responses of two
// tournaments. Switching tournament never keeps the previous one's rankings or result on screen, and never asks for
// the new tournament's result before its own ranking list has confirmed the chosen algorithm.
import fs from "node:fs";
import path from "node:path";

import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import messages from "@/i18n/messages/en.json";
import type { SlotProps } from "@/disciplines/types";
import { OW_METADATA } from "@/test/discipline-metadata";
import type { AlgorithmAnalytics, PerformanceV2, TournamentAnalytics } from "@/types/analytics.types";

import AnalyticsBoard from "./AnalyticsBoard";

const nav = vi.hoisted(() => ({
  params: new URLSearchParams(),
  replace: vi.fn(),
  push: vi.fn()
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: nav.replace, push: nav.push }),
  usePathname: () => "/tournaments/analytics",
  useSearchParams: () => nav.params
}));

const api = vi.hoisted(() => ({
  getAlgorithms: vi.fn(),
  getAnalytics: vi.fn(),
  getPerformanceV2: vi.fn(),
  getStandingsDistribution: vi.fn(),
  getPlayerExplanation: vi.fn()
}));
vi.mock("@/services/analytics.service", () => ({ default: api }));
vi.mock("@/hooks/usePermissions", () => ({
  usePermissions: () => ({ hasPermission: () => false, canAccessPermission: () => false, isSuperuser: false })
}));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

interface Capture {
  input_old_wire: {
    analytics: { body: TournamentAnalytics };
    algorithms: { body: { results: AlgorithmAnalytics[] } };
  };
}
const FIXTURES = path.join(__dirname, "..", "__fixtures__", "pre-move");
const capture = (name: string) =>
  JSON.parse(fs.readFileSync(path.join(FIXTURES, name), "utf8")) as Capture;
const MAIN = capture("analytics.tournament.linear.json");
const OTHER = capture("analytics.tournament_other.linear.json");
/** The frozen capture predates `display`: with no game override a roster row is shown under its own name. */
const withDisplay = (body: TournamentAnalytics): TournamentAnalytics => ({
  ...body,
  teams: body.teams.map((team) => ({
    ...team,
    players: team.players.map((player) => ({
      ...player,
      display: { name: player.name, tag: null, canonical: player.name, snapshot: null }
    }))
  }))
});
const TOURNAMENT = 910_000;
const OTHER_TOURNAMENT = 910_001;

let root: Root | null = null;
let container: HTMLElement;
let client: QueryClient;

async function settle() {
  for (let turn = 0; turn < 6; turn += 1) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

function board(tournamentId: number, workspaceId: number, canSeeFlags: boolean, canReadV2: boolean) {
  const props: SlotProps["analytics"] = {
    tournamentId,
    workspaceId,
    metadata: OW_METADATA,
    tournamentGrid: null,
    canReadV2,
    canUpdate: false,
    canSeeFlags,
    ended: true,
    hero: (parts) => (
      <header data-testid="hero" data-teams={parts.counts?.teams ?? ""}>
        {parts.controls}
        {parts.lede}
        {parts.stats}
      </header>
    )
  };
  return (
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={messages}>
        <AnalyticsBoard {...props} />
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
}

async function render(
  tournamentId: number,
  workspaceId: number,
  query: string,
  canSeeFlags = false,
  canReadV2 = false
) {
  nav.params = new URLSearchParams(query);
  await act(async () => {
    root ??= createRoot(container);
    root.render(board(tournamentId, workspaceId, canSeeFlags, canReadV2));
  });
  await settle();
}

const hero = () => container.querySelector<HTMLElement>("[data-testid=hero]");
/** The board's ranking picker, which it hands to the host's hero. */
const rankingPicker = () => hero()?.querySelector<HTMLElement>('[aria-haspopup="menu"]') ?? null;

beforeEach(() => {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  container = document.createElement("div");
  document.body.appendChild(container);
  for (const fn of [...Object.values(api), nav.replace, nav.push]) fn.mockReset();
  api.getAnalytics.mockImplementation(async (tournamentId: number) =>
    withDisplay((tournamentId === TOURNAMENT ? MAIN : OTHER).input_old_wire.analytics.body)
  );
});

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  container.remove();
});

describe("Overwatch analytics board", () => {
  it("shows the tournament's result for the ranking named in the URL, through the host's hero", async () => {
    api.getAlgorithms.mockResolvedValue(MAIN.input_old_wire.algorithms.body);

    await render(TOURNAMENT, 910_000, `tournamentId=${TOURNAMENT}&algorithm=2`);

    expect(api.getAnalytics).toHaveBeenCalledWith(TOURNAMENT, 2, 910_000, expect.objectContaining({ signal: expect.anything() }));
    expect(container.textContent).toContain("P4 team_home");
    expect(rankingPicker()?.textContent).toBe("Algorithm Linear");
    expect(hero()?.dataset.teams).toBe(String(MAIN.input_old_wire.analytics.body.summary.total_teams));
    expect(api.getPerformanceV2).not.toHaveBeenCalled();
    // Roles come from the owner metadata the host handed in (the analytics DTO's nested tournament has no owner
    // scope): roster glyphs are the known Overwatch roles, named — never the neutral unknown mark.
    expect(container.querySelector('[role="img"][aria-label="Support"]')).not.toBeNull();
    expect(container.querySelector('[role="img"][aria-label^="Unknown"]')).toBeNull();
  });

  it("drops the previous tournament's board and waits for the new one's own rankings before reading its result", async () => {
    api.getAlgorithms.mockResolvedValueOnce(MAIN.input_old_wire.algorithms.body);
    await render(TOURNAMENT, 910_000, `tournamentId=${TOURNAMENT}&algorithm=2`);
    expect(container.textContent).toContain("P4 team_home");

    const other = Promise.withResolvers<{ results: AlgorithmAnalytics[] }>();
    api.getAlgorithms.mockReturnValueOnce(other.promise);
    await render(OTHER_TOURNAMENT, 910_001, `tournamentId=${OTHER_TOURNAMENT}&algorithm=2`);

    // Pending: nothing of the first tournament stands in, and its algorithm id is not trusted yet.
    expect(container.textContent).not.toContain("P4 team_home");
    expect(rankingPicker()).toBeNull();
    expect(hero()?.dataset.teams).toBe("");
    expect(api.getAnalytics).not.toHaveBeenCalledWith(OTHER_TOURNAMENT, expect.anything(), expect.anything(), expect.anything());

    await act(async () => other.resolve(OTHER.input_old_wire.algorithms.body));
    await settle();

    expect(api.getAnalytics).toHaveBeenLastCalledWith(OTHER_TOURNAMENT, 2, 910_001, expect.anything());
    expect(container.textContent).toContain("P4 team_other_home");
    expect(container.textContent).not.toContain("P4 team_home");
  });

  it("replaces a ranking this tournament does not offer with its preferred one, without reading it", async () => {
    api.getAlgorithms.mockResolvedValue(MAIN.input_old_wire.algorithms.body);

    await render(TOURNAMENT, 910_000, `tournamentId=${TOURNAMENT}&algorithm=99`);

    expect(nav.replace).toHaveBeenCalledWith(`/tournaments/analytics?tournamentId=${TOURNAMENT}&algorithm=2`);
    expect(api.getAnalytics).not.toHaveBeenCalled();
    expect(nav.push).not.toHaveBeenCalled();
  });

  it("picks another ranking from the menu, keeping the tournament", async () => {
    const algorithms = MAIN.input_old_wire.algorithms.body;
    const other = algorithms.results.find((item) => item.id !== 2)!;
    api.getAlgorithms.mockResolvedValue(algorithms);
    await render(TOURNAMENT, 910_000, `tournamentId=${TOURNAMENT}&algorithm=2`);

    act(() => {
      rankingPicker()?.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true, button: 0 }));
    });
    const items = Array.from(document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'));
    expect(items.find((item) => item.getAttribute("aria-checked") === "true")?.textContent).toBe("Linear");
    act(() => items.find((item) => item.textContent === other.name)?.click());

    expect(nav.push).toHaveBeenCalledWith(`/tournaments/analytics?tournamentId=${TOURNAMENT}&algorithm=${other.id}`);
  });

  it("shows the flags only to those who run the tournament, and reads the result again once the viewer is one", async () => {
    const { standings, kpi } = messages.analytics.community;
    const { colFlags } = messages.analytics.standings;
    const query = `tournamentId=${TOURNAMENT}&algorithm=2`;
    const flagged = withDisplay(MAIN.input_old_wire.analytics.body);
    // What the server answers everybody else with.
    const unflagged: TournamentAnalytics = {
      ...flagged,
      summary: { ...flagged.summary, anomaly_count: 0 },
      teams: flagged.teams.map((team) => ({
        ...team,
        anomalies: [],
        players: team.players.map((player) => ({ ...player, anomalies: [] }))
      }))
    };
    api.getAlgorithms.mockResolvedValue(MAIN.input_old_wire.algorithms.body);
    api.getAnalytics.mockResolvedValueOnce(unflagged).mockResolvedValueOnce(flagged);

    await render(TOURNAMENT, 910_000, query);
    expect(hero()?.querySelectorAll("dt")).toHaveLength(5);
    expect(hero()?.textContent).not.toContain(kpi.watch);
    expect(container.textContent).not.toContain(standings.sortWatch);
    await render(TOURNAMENT, 910_000, `${query}&view=table`);
    expect(container.querySelector("table")).not.toBeNull();
    expect(container.querySelector("table")?.textContent).not.toContain(colFlags);

    await render(TOURNAMENT, 910_000, query, true);
    expect(api.getAnalytics).toHaveBeenCalledTimes(2);
    expect(hero()?.querySelectorAll("dt")).toHaveLength(6);
    expect(hero()?.textContent).toContain(kpi.watch);
    expect(container.textContent).toContain(standings.sortWatch);
    await render(TOURNAMENT, 910_000, `${query}&view=table`, true);
    expect(container.querySelector("table")?.textContent).toContain(colFlags);
  });

  it("shows a player's strength with its precision, and names the stats behind it", async () => {
    const { teams } = MAIN.input_old_wire.analytics.body;
    const player = [...teams].sort((left, right) => (left.placement ?? 99) - (right.placement ?? 99))[0].players[0];
    const strength: PerformanceV2 = {
      tournament_id: TOURNAMENT,
      player_id: player.id,
      algorithm_id: 9,
      impact_score: 81.4,
      raw_value: 1.2,
      confidence: 0.571,
      log_coverage: 1,
      local_mean: 0,
      local_std: 1,
      local_residual: 1.2,
      local_zscore: 1.2,
      local_percentile: 88,
      local_reference_n: 12,
      local_band_min_div: null,
      local_band_max_div: null,
      top_features: null
    };
    api.getAlgorithms.mockResolvedValue(MAIN.input_old_wire.algorithms.body);
    api.getPerformanceV2.mockResolvedValue([strength]);
    api.getStandingsDistribution.mockResolvedValue([]);
    api.getPlayerExplanation.mockResolvedValue({
      algorithm_id: 9,
      entity_id: player.id,
      entity_kind: "player",
      tournament_id: TOURNAMENT,
      base_value: 0,
      contributions: [
        { feature: "final_blows", shap: 0.9, value: null },
        { feature: "opp_avg_mu", shap: -0.4, value: 23.1 }
      ]
    });

    await render(TOURNAMENT, 910_000, `tournamentId=${TOURNAMENT}&algorithm=2&view=table`, false, true);
    const { colImpact, precisionTitle } = messages.analytics.standings;
    const table = container.querySelector("table");
    expect(table?.textContent).toContain(colImpact);
    const precision = table?.querySelector(`[title="${precisionTitle}"]`);
    expect(precision?.textContent).toBe("57%");
    expect(precision?.parentElement?.textContent).toContain("81");

    act(() => table?.querySelector<HTMLElement>(`button[aria-label="${messages.analytics.explanation.trigger}"]`)?.click());
    await settle();
    // A stat of the catalogue by its name; a row from before the recompute names none.
    const lines = Array.from(document.querySelectorAll("li"), (line) => line.textContent ?? "");
    expect(lines.some((line) => line.startsWith(messages.matches.stat.finalBlows))).toBe(true);
    expect(lines.some((line) => line.startsWith(messages.analytics.explanation.otherFeature))).toBe(true);
    expect(document.body.textContent).not.toContain("opp_avg_mu");
  });

  it("explains a figure on a tap, which neither hovers nor focuses it", async () => {
    api.getAlgorithms.mockResolvedValue(MAIN.input_old_wire.algorithms.body);
    await render(TOURNAMENT, 910_000, `tournamentId=${TOURNAMENT}&algorithm=2`);
    const { label, plain } = messages.analytics.glossary.avg_confidence;

    expect(document.querySelector('[role="tooltip"]')).toBeNull();
    act(() => hero()?.querySelector<HTMLElement>(`button[aria-label="${label}"]`)?.click());

    expect(document.querySelector('[role="tooltip"]')?.textContent).toContain(plain);
  });
});
