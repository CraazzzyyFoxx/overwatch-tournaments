// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import ru from "@/i18n/messages/ru.json";
import type { Team } from "@/types/team.types";
import type { TournamentOdds } from "@/types/tournament.types";

import { OddsHistory } from "./OddsHistory";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/dynamic", async () => {
  const chart = await import("./OddsChart");
  return { default: () => chart.default };
});

type Steps = TournamentOdds["steps"];
type Turn = TournamentOdds["turning_point"];

/** One step per row of chances, team 1 first; the first is the start, every other one has a series. */
const line = (...chances: number[][]): Steps =>
  chances.map((row, index) => ({
    encounter_ids: index === 0 ? [] : [100 + index],
    title: Object.fromEntries(row.map((chance, team) => [String(team + 1), chance]))
  }));

let container: HTMLDivElement;
let root: Root;

async function render(
  steps: Steps,
  {
    turn = null,
    finished = false,
    locale = "en"
  }: { turn?: Turn; finished?: boolean; locale?: "en" | "ru" } = {}
) {
  const teamIds = Object.keys(steps[0].title).map(Number);
  const teams = new Map(teamIds.map((id) => [id, { id, name: `Team ${id}` } as Team]));
  await act(async () =>
    root.render(
      <NextIntlClientProvider locale={locale} messages={locale === "en" ? en : ru} timeZone="UTC">
        <OddsHistory
          steps={steps}
          turn={turn}
          teamIds={teamIds}
          teams={teams}
          finished={finished}
        />
      </NextIntlClientProvider>
    )
  );
}

const curves = () => container.querySelectorAll("path.recharts-line-curve");
const legend = () => [...container.querySelectorAll("li")].map((item) => item.textContent);
const words = () => [...container.querySelectorAll("p")].map((item) => item.textContent);

// happy-dom lays nothing out, and recharts draws nothing in a box of 0x0.
const measure = HTMLElement.prototype.getBoundingClientRect;
beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function (
    this: HTMLElement
  ) {
    return this.classList.contains("recharts-responsive-container")
      ? new DOMRect(0, 0, 340, 200)
      : measure.call(this);
  });
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
});

describe("OddsHistory", () => {
  it("draws the only team of a tournament", async () => {
    await render(line([1], [1]));
    expect(curves()).toHaveLength(1);
    expect(legend()).toEqual(["Team 1: >99% at first, >99% at most, >99% now"]);
    expect(words()).toEqual([]);
  });

  it("says in words how two teams moved and links the match that turned it", async () => {
    const turn = {
      encounter_id: 102,
      team_id: 2,
      opponent_id: 1,
      team_score: 3,
      opponent_score: 2,
      before: 0.3,
      after: 1
    };
    await render(line([0.5, 0.5], [0.7, 0.3], [0, 1]), { turn, finished: true });

    expect(curves()).toHaveLength(2);
    expect(container.querySelector("svg[role=application]")?.getAttribute("aria-label")).toBe(
      "Title chance by series played"
    );
    // The end is the result: certain, unlike a simulated 0 or 1.
    expect(legend()).toEqual([
      "Team 2: 50% at first, 100% at most, 100% at the end",
      "Team 1: 50% at first, 70% at most, 0% at the end"
    ]);
    expect(words()).toEqual([
      "The turning point was Team 2 3:2 Team 1: it raised the title chance of Team 2 from 30% to 100%."
    ]);
    const link = container.querySelector("a");
    expect([link?.getAttribute("href"), link?.textContent]).toEqual([
      "/encounters/102",
      "Team 2 3:2 Team 1"
    ]);

    await render(line([0.5, 0.5], [0.3, 0.7]), {
      locale: "ru",
      turn: { ...turn, encounter_id: 101, after: 0.7 }
    });
    expect(words()).toEqual([
      "Турнир переломил матч Team 2 3:2 Team 1: шанс Team 2 на титул вырос с 30\u00a0% до 70\u00a0%."
    ]);
  });

  it("gives a change without a series its own point between two series", async () => {
    const steps = line([0.5, 0.5], [0.6, 0.4], [0.3, 0.7], [0.2, 0.8]);
    steps[2].encounter_ids = [];
    await render(steps);
    expect(
      container.querySelector("path.recharts-line-curve")?.getAttribute("d")?.match(/[ML]/g)
    ).toHaveLength(4);

    const chart = container.querySelector<SVGElement>("svg[role=application]");
    const heard: (string | undefined)[] = [];
    await act(async () => chart?.focus());
    for (let step = 0; step < 4; step++) {
      heard.push(container.querySelector(".recharts-tooltip-wrapper .font-medium")?.textContent);
      await act(
        async () =>
          void chart?.dispatchEvent(
            new KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true })
          )
      );
    }
    expect(heard).toEqual([
      "Before the start",
      "After 1 series",
      "After 1 series, the bracket changed",
      "After 2 series"
    ]);
  });

  it("draws five of thirty teams by their peak and says how far the others got", async () => {
    const start = Array.from({ length: 30 }, () => 1 / 30);
    const middle = start.map((_, index) => (index === 29 ? 0.4 : index === 7 ? 0.181 : 0.01));
    const now = start.map((_, index) => (index < 3 ? 0.3 - index / 100 : 0.001));
    await render(line(start, middle, now));

    expect(curves()).toHaveLength(5);
    expect(legend().map((text) => text?.split(":")[0])).toEqual([
      "Team 30",
      "Team 1",
      "Team 2",
      "Team 3",
      "Team 8"
    ]);
    expect(legend()[0]).toContain("3% at first, 40% at most, <1% now");
    // 3.3%, rounded up.
    expect(words()).toEqual([
      "25 more teams never rose above 4%. Every team is in the table below."
    ]);
  });
});
