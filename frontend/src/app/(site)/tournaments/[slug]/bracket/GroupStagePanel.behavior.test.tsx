// @vitest-environment happy-dom
//
// A Swiss bye is told at the end of the round it belongs to, in the tree and in the phone's list alike.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type { Encounter } from "@/types/encounter.types";
import type { Stage, Standings } from "@/types/tournament.types";

import { GroupStagePanel } from "./GroupStagePanel";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let isMobile = false;
vi.mock("@/hooks/useMobile", () => ({ useIsMobile: () => isMobile }));
vi.mock("next/navigation", () => ({
  usePathname: () => "/tournaments/1/bracket",
  useSearchParams: () => new URLSearchParams()
}));

const stage = { id: 3, name: "Swiss", stage_type: "swiss", is_published: true, items: [], scoring: {} } as unknown as Stage;

const encounter = (id: number, round: number, status: "completed" | "open") =>
  ({
    id,
    name: `M${id}`,
    slot_count: 2,
    round,
    best_of: 3,
    tournament_id: 1,
    stage_id: 3,
    status,
    result_status: "none",
    is_live: false,
    matches: [],
    games: [],
    teams: []
  }) as unknown as Encounter;

const standing = (teamId: number, name: string, byeRounds?: number[]) =>
  ({
    stage_id: 3,
    team_id: teamId,
    team: { name },
    position: teamId,
    points: 0,
    bye_rounds: byeRounds
  }) as unknown as Standings;

let root: Root | null = null;

/** The byes on screen, with the matches tab open. */
function byes(standings: Standings[]) {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() =>
    root!.render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale="en" messages={en}>
          <GroupStagePanel
            stage={stage}
            stages={[stage]}
            encounters={[encounter(1, 1, "completed"), encounter(2, 2, "open")]}
            standings={standings}
          />
        </NextIntlClientProvider>
      </QueryClientProvider>
    )
  );
  return Array.from(container.querySelectorAll("[data-bye]"), (node) => node.textContent);
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  isMobile = false;
  document.body.innerHTML = "";
});

describe("GroupStagePanel byes", () => {
  const table = [standing(1, "zMize", [1]), standing(2, "Nova", [2]), standing(3, "Void", [])];

  it("names every round's bye in the tree", () => {
    expect(byes(table)).toEqual(["zMize has a bye this round", "Nova has a bye this round"]);
  });

  it("names only the open round's bye on a phone", () => {
    isMobile = true;
    expect(byes(table)).toEqual(["Nova has a bye this round"]);
  });

  it("says nothing when nobody sat a round out", () => {
    expect(byes([standing(1, "zMize", []), standing(2, "Nova")])).toEqual([]);
  });
});
