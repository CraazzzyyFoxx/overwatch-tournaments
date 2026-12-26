// @vitest-environment happy-dom
//
// Below `md` the profile's series are a list: result, opponent and score first, one link per row. The table keeps the
// wider screens, and only one of the two is ever displayed.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type { EncounterWithUserStats } from "@/types/user.types";

import MatchesTable from "./MatchesTable";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({
  usePathname: () => "/users/Ana-1234",
  useSearchParams: () => new URLSearchParams(),
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() })
}));
vi.mock("@/hooks/useGameDescriptors", () => ({ useGameDescriptors: () => new Map() }));

const seat = (teamId: number, name: string, score: number) => ({
  id: teamId, slot: teamId, team_id: teamId, name, score, placement: null, players: []
});

/** A series of team 1, the profile owner's. */
const series = (id: number, own: number, other: number, over: Partial<EncounterWithUserStats> = {}) =>
  ({
    id, name: "Nova vs Void", slot_count: 2, round: 1, best_of: 3, tournament_id: 9, discipline: "overwatch",
    status: "completed", closeness: null, has_logs: false, result_status: "confirmed", user_team_id: 1,
    tournament: { id: 9, name: "Anak Cup" }, stage: { id: 3, name: "Playoffs" }, stage_item: null,
    teams: [seat(1, "Nova", own), seat(2, "Void", other)], matches: [], ...over
  }) as unknown as EncounterWithUserStats;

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

async function render(encounters: EncounterWithUserStats[]) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <MatchesTable
            encounters={encounters}
            total={encounters.length}
            page={1}
            perPage={15}
            selfUserId={7}
            opponents={[]}
            stages={{ group: { w: 0, l: 0 }, playoffs: { w: 0, l: 0 }, finals: { w: 0, l: 0 } }}
          />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  return Array.from(container.querySelectorAll("li"), (row) => ({
    href: Array.from(row.querySelectorAll("a"), (link) => link.getAttribute("href")),
    result: row.querySelector('[role="img"]')?.getAttribute("aria-label") ?? null,
    text: row.textContent ?? ""
  }));
}

describe("the profile's series on a phone", () => {
  it("leads with the result, the opponent and the score, and links the row to the series", async () => {
    const rows = await render([series(51, 2, 1), series(52, 0, 2), series(53, 1, 1)]);
    const { word } = en.tournamentDetail.result;

    expect(rows.map((row) => row.result)).toEqual([word.w, word.l, word.d]);
    expect(rows.map((row) => row.href)).toEqual([["/encounters/51"], ["/encounters/52"], ["/encounters/53"]]);
    expect(rows[0].text).toContain("vs Void2–1");
    expect(rows[1].text).toContain("vs Void0–2");
    expect(rows[2].text).toContain("vs Void1–1");
    expect(rows[0].text).toMatch(/Anak Cup · Playoffs$/);
  });

  it("shows no result for a series the player has no seat in", async () => {
    const [row] = await render([series(51, 2, 1, { user_team_id: null })]);

    expect(row.result).toBeNull();
    expect(row.text).toContain("Nova vs Void—");
  });

  it("displays the list or the table, never both", async () => {
    await render([series(51, 2, 1)]);

    expect(container.querySelector("li")?.closest("ul")?.className).toContain("md:hidden");
    expect(container.querySelector("table")?.parentElement?.className).toContain("max-md:hidden");
  });
});
