// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, describe, expect, it, vi } from "vitest";

import messages from "@/i18n/messages/en.json";
import type { SeriesSlot } from "@/lib/encounter/detail";
import type { Encounter, Match } from "@/types/encounter.types";
import type { EncounterGame } from "@/types/tournament.types";
import EncounterMapRow from "./EncounterMapRow";

vi.mock("@/hooks/useAuthProfile", () => ({ useAuthProfile: () => ({ status: "anonymous" }) }));
// The dialog fetches on open; the row only has to offer it.
vi.mock("@/components/match/MatchStatsDialog", () => ({
  default: ({ trigger }: { trigger: React.ReactNode }) => trigger
}));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const teams = [
  { id: 1, slot: 1, team_id: 1, name: "INDIGO", seed: null, score: 2, placement: 1, active: true },
  { id: 2, slot: 2, team_id: 2, name: "ShaMan", seed: null, score: 0, placement: 2, active: true }
] as Encounter["teams"];

const ilios = {
  id: 1885,
  duration_s: 791,
  raw_available: false,
  map: { id: 21, name: "Ilios", image_path: null, attrs: {} },
  mode: { id: 3, name: "Control", image_path: null }
} as unknown as Match;

const confirmed = (one: number, two: number) =>
  ({
    position: 3,
    state: "confirmed",
    map: null,
    teams: [
      { encounter_team_id: 1, score: one },
      { encounter_team_id: 2, score: two }
    ]
  }) as unknown as EncounterGame;

const slot = (overrides: Partial<SeriesSlot>): SeriesSlot => ({
  index: 3,
  game: null,
  match: null,
  parsedScore: null,
  winner: null,
  isLive: false,
  ...overrides
});

let root: Root | null = null;
let host: HTMLElement;

function render(value: SeriesSlot) {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  act(() =>
    root?.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        <EncounterMapRow slot={value} names={{ one: "INDIGO", two: "ShaMan" }} teams={teams} series={[]} />
      </NextIntlClientProvider>
    )
  );
  return host;
}

afterEach(() => {
  act(() => root?.unmount());
  host.remove();
});

describe("EncounterMapRow", () => {
  it("shows a confirmed log with its number, score and statistics", () => {
    const row = render(slot({ match: ilios, game: confirmed(2, 1), parsedScore: { one: 2, two: 1 } }));
    expect(row.textContent).toMatch(/^3Ilios/);
    expect(row.querySelector('[aria-label="INDIGO 2, ShaMan 1"]')).not.toBeNull();
    expect(row.querySelector('button[aria-label*="Ilios"]')).not.toBeNull();
  });

  it("gives a log nobody could place the same row, with its own score but no result", () => {
    const row = render(slot({ index: null, match: ilios, parsedScore: { one: 2, two: 1 } }));
    expect(row.textContent).toMatch(/^–Ilios/);
    expect(row.textContent).toContain("2:1");
    expect(row.querySelector('[aria-label="Result not confirmed"]')?.textContent).toBe("—");
    expect(row.querySelector('button[aria-label*="Ilios · #1885"]')).not.toBeNull();
  });

  it("names a played map without a log and offers no statistics for it", () => {
    const row = render(slot({ game: confirmed(1, 0) }));
    expect(row.textContent).toContain("Map without a log");
    expect(row.querySelector("button")).toBeNull();
  });
});
