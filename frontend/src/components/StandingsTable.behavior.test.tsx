// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import en from "@/i18n/messages/en.json";
import type { Stage, StageType, Standings } from "@/types/tournament.types";

import StandingsTable from "./StandingsTable";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

function renderTable(stageType: StageType, enabled: boolean, groups = true, byes: Record<number, number[]> = {}) {
  const stages = [
    { id: 1, stage_type: "swiss", scoring: {} },
    { id: 2, stage_type: stageType, scoring: {} }
  ] as Stage[];
  const standings = [1, 2, 3].map((position) => ({
    position,
    overall_position: position,
    team_id: position,
    team: { name: `Team ${position}` },
    stage_id: 2,
    stage: null,
    tie_group: position <= 2 ? 1 : null,
    points: 2.5,
    win: 1,
    draw: 1,
    lose: 0,
    bye_rounds: byes[position] ?? [],
    tiebreak_order: enabled ? ["points", "progressive_score"] : ["points"],
    tb_metrics: enabled ? { progressive_score: position === 1 ? 3.5 : 0 } : null,
    progressive_rounds: !enabled ? null : position === 1 ? { 10: 2.5, 2: 1, 1: 0 } : {}
  }) as Standings);
  act(() =>
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale="en" messages={en}>
          <StandingsTable
            standings={standings}
            stages={stages}
            is_groups={groups}
            cuts={{ upper: [1], advance: [2] }}
          />
        </NextIntlClientProvider>
      </QueryClientProvider>
    )
  );
  return {
    headers: Array.from(container.querySelectorAll("thead th"), (cell) => cell.textContent),
    rows: container.querySelectorAll("tbody tr")
  };
}

describe("the group table's first columns", () => {
  it("puts the points it is sorted by right after the team", () => {
    const { headers, rows } = renderTable("round_robin", false);
    expect(headers.slice(0, 4)).toEqual(["#", en.standings.colTeam, en.standings.colPts, en.standings.colWDL]);
    expect(Array.from(rows[0].children, (cell) => cell.textContent).slice(1, 4)).toEqual(["Team 1", "2.5", "1·1·0"]);
  });

  it("names the rounds a team sat out under that team only", () => {
    const { rows } = renderTable("swiss", false, true, { 1: [1], 3: [1, 4] });
    const notes = Array.from(rows, (row) => row.querySelector("[data-bye]")?.textContent ?? null);
    // Rows 1 and 3 of the DOM are the cut lines.
    expect(notes).toEqual(["bye in round 1", null, null, null, "byes in rounds 1, 4"]);
  });

  it("leaves the byes out of the overall table", () => {
    renderTable("swiss", false, false, { 1: [1] });
    expect(container.querySelector("[data-bye]")).toBeNull();
  });
});

describe("team Swiss progress", () => {
  it("aligns tied rows and both cut lines and opens cumulative scores in round order", async () => {
    const { headers, rows } = renderTable("swiss", true);
    const progress = headers.indexOf("Progress");
    expect(progress).toBeGreaterThan(0);
    expect(container.textContent).toContain(en.common.tiebreakers);
    expect(container.textContent).toContain(en.common.tiebreakerMetrics.progressive_score);
    const [first, upper, second, advance, third] = rows;
    for (const row of [first, second, third]) expect(row.children).toHaveLength(headers.length);
    for (const row of [upper, advance]) {
      expect(row.children[0].getAttribute("colspan")).toBe(String(headers.length));
    }
    expect(second.querySelector("[data-rank]")?.textContent).toBe("1");
    const button = first.children[progress].querySelector("button")!;
    expect(button.textContent).toBe("3.5");
    expect(button.getAttribute("aria-label")).toContain("Team 1");
    await act(async () => button.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(Array.from(dialog.querySelectorAll("dt, dd"), (item) => item.textContent)).toEqual([
      "Round 1", "0", "Round 2", "1", "Round 10", "2.5", "Total", "3.5"
    ]);
  });

  it("keeps zero visible before any round closes", async () => {
    const { rows } = renderTable("swiss", true);
    const button = rows[2].querySelector("button")!;
    expect(button.textContent).toBe("0");
    await act(async () => button.click());
    const dialog = document.querySelector('[role="dialog"]')!;
    expect(dialog.querySelector("dt")?.textContent).toBe("Total");
    expect(dialog.querySelector("dd")?.textContent).toBe("0");
  });

  it.each([
    ["swiss", false, true],
    ["round_robin", true, true],
    ["individual_swiss", true, true],
    ["swiss", true, false]
  ] as const)("keeps the original columns for %s, enabled=%s, groups=%s", (stage, enabled, groups) => {
    const { headers, rows } = renderTable(stage, enabled, groups);
    expect(headers).not.toContain("Progress");
    expect(rows[0].children).toHaveLength(groups ? 8 : 6);
    if (groups) expect(rows[1].children[0].getAttribute("colspan")).toBe("8");
  });
});
