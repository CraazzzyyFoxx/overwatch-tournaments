// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import en from "@/i18n/messages/en.json";
import type { Encounter, Match } from "@/types/encounter.types";
import type { EncounterGame } from "@/types/tournament.types";

import { MatchCard } from "./MatchCard";

const seat = (slot: number, name: string, score: number) => ({ id: slot, slot, team_id: slot, name, score });

const game = (position: number, name: string | null, score?: [number, number]) =>
  ({
    position,
    map_id: name && position,
    map: name && { id: position, name },
    state: score ? "confirmed" : "awaiting_result",
    teams: (score ?? []).map((value, index) => ({ encounter_team_id: index + 1, score: value }))
  }) as unknown as EncounterGame;

const log = (position: number, name: string, score: [number, number]) =>
  ({
    id: 70 + position,
    map_index: position,
    map_id: position,
    map: { id: position, name },
    participants: score.map((value, index) => ({ encounter_team_id: index + 1, team_facts: { score: value } }))
  }) as unknown as Match;

const encounter = (fields: Partial<Encounter>) =>
  ({
    id: 1,
    status: "open",
    is_live: true,
    best_of: 3,
    current_map_index: null,
    teams: [seat(1, "Alpha", 1), seat(2, "Bravo", 0)],
    games: [],
    matches: [],
    ...fields
  }) as unknown as Encounter;

function draw(fields: Partial<Encounter>, streamsCount?: number) {
  const container = document.createElement("div");
  container.innerHTML = renderToStaticMarkup(
    <NextIntlClientProvider locale="en" messages={en}>
      <MatchCard encounter={encounter(fields)} eyebrow="Round 1" streamsCount={streamsCount} />
    </NextIntlClientProvider>
  );
  return {
    text: container.textContent ?? "",
    maps: [...container.querySelectorAll("li")].map((chip) => chip.textContent)
  };
}

describe("MatchCard", () => {
  it("shows the finished maps with their score, then the one being played", () => {
    const games = [game(1, "Busan", [2, 0]), game(2, "Dorado"), game(3, null)];

    expect(draw({ games }).maps).toEqual(["Busan 2:0", "Dorado, playing"]);
  });

  it("keeps a finished series to its played maps, the log's score first", () => {
    const games = [game(1, "Busan", [1, 0]), game(2, "Ilios", [2, 1]), game(3, "Oasis")];
    const matches = [log(1, "Busan", [2, 0])];

    expect(draw({ status: "completed", is_live: false, games, matches }).maps).toEqual(["Busan 2:0", "Ilios 2:1"]);
  });

  it("counts the channels on air in the live pill, and names none at zero", () => {
    expect(draw({}, 3).text).toContain("Live, 3 streaming");
    expect(draw({}, 0).text).not.toContain("streaming");
  });
});
