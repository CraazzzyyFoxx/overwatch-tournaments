// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import messages from "@/i18n/messages/en.json";
import type { Encounter, Match } from "@/types/encounter.types";
import LobbyMaps from "./LobbyMaps";

vi.mock("@/hooks/useAuthProfile", () => ({ useAuthProfile: () => ({ status: "anonymous" }) }));
// The header is drawn from the row's own data while the statistics are still loading.
vi.mock("@/services/encounter.service", () => ({ default: { getMatch: () => new Promise(() => {}) } }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const seat = (id: number, name: string) => ({ id, slot: id, team_id: id, name, score: 0, active: true });

const log = (id: number, mapIndex: number | null, map: string, scores: Record<number, number>) =>
  ({
    id,
    map_index: mapIndex,
    map_id: id,
    log_name: `Log-2026-12-20-18-0${id}-00.txt`,
    duration_s: 600,
    raw_available: false,
    map: { id, name: map, image_path: null, attrs: {} },
    mode: null,
    encounter: null,
    participants: Object.entries(scores).map(([team, score]) => ({
      encounter_team_id: Number(team),
      slot: Number(team),
      name: ["Alpha", "Bravo", "Charlie", "Delta"][Number(team) - 1],
      team_facts: { score }
    }))
  }) as unknown as Match;

const lobby = (matches: Match[]) =>
  ({
    id: 1,
    scoring_preset: "points",
    best_of: 3,
    result_status: "none",
    current_map_index: null,
    games: [],
    teams: [seat(1, "Alpha"), seat(2, "Bravo"), seat(3, "Charlie"), seat(4, "Delta")],
    matches
  }) as unknown as Encounter;

let root: Root | null = null;
let host: HTMLElement;

function render(encounter: Encounter) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root?.render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
          <LobbyMaps encounter={encounter} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    )
  );
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host.remove();
});

describe("LobbyMaps", () => {
  it("lists a log no game is bound to after the numbered ones, without a two-team score", () => {
    const page = render(lobby([log(5, null, "Ilios", { 3: 2, 4: 1 }), log(6, 1, "Nepal", { 1: 2, 2: 0 })]));
    expect(page.textContent).toMatch(/1Nepal.*–Ilios/);
    expect(page.textContent).not.toContain("2:0");
    expect(page.querySelector('[aria-label="Result not confirmed"]')).toBeNull();
    expect(page.querySelectorAll("button")).toHaveLength(2);
  });

  it("opens the statistics under the teams of that log, not the lobby's first two seats", () => {
    const page = render(lobby([log(5, null, "Ilios", { 2: 0, 3: 2, 4: 1 })]));
    act(() => page.querySelector<HTMLButtonElement>('button[aria-label*="Ilios · #5"]')?.click());
    const teams = [...document.querySelectorAll('[role="dialog"] ol > li')].map((item) => item.textContent);
    expect(teams).toEqual(["Bravo0", "Charlie2", "Delta1"]);
  });

  it("draws nothing for a lobby without logs", () => {
    expect(render(lobby([])).textContent).toBe("");
  });
});
