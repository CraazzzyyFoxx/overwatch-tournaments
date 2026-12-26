// @vitest-environment happy-dom
//
// Which round the phone's bracket opens on: the first one in play order that
// still holds an unsettled match, the last one played once everything is.
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type { Encounter } from "@/types/encounter.types";
import type { StageType } from "@/types/tournament.types";

import { MobileBracket } from "./MobileBracket";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", () => ({
  usePathname: () => "/tournaments/1/bracket",
  useSearchParams: () => new URLSearchParams()
}));

const match = (id: number, round: number, status: "completed" | "open") =>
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

/** Four teams: upper rounds 1 and 2, lower rounds -1 and -2, the grand final in round 3. */
const doubleElimination = (openRounds: number[]) =>
  [1, 1, 2, -1, -2, 3].map((round, index) =>
    match(index + 1, round, openRounds.includes(round) ? "open" : "completed")
  );

let root: Root | null = null;

function openedRound(encounters: Encounter[], type: StageType): string | undefined {
  const container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
  act(() =>
    root!.render(
      <QueryClientProvider client={new QueryClient()}>
        <NextIntlClientProvider locale="en" messages={en}>
          <MobileBracket encounters={encounters} type={type} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    )
  );
  const opened = [...container.querySelectorAll("a")].map((link) => link.getAttribute("href"));
  expect(opened).toHaveLength(1);
  return opened[0]?.replace("/encounters/", "");
}

afterEach(() => {
  act(() => root?.unmount());
  root = null;
  document.body.innerHTML = "";
});

describe("MobileBracket's opening round", () => {
  it("is the grand final of a finished double elimination, not the lower final", () => {
    expect(openedRound(doubleElimination([]), "double_elimination")).toBe("6");
  });

  it("is the lower final while the grand final waits for it", () => {
    expect(openedRound(doubleElimination([-2, 3]), "double_elimination")).toBe("5");
  });

  it("is the round in play of a Swiss stage", () => {
    const rounds = [match(1, 1, "completed"), match(2, 2, "open"), match(3, 3, "open")];
    expect(openedRound(rounds, "swiss")).toBe("2");
  });
});
