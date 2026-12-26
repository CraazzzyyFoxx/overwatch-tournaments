// @vitest-environment happy-dom
import { NextIntlClientProvider } from "next-intl";
import { act, type ComponentProps } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vitest";

import { pickBanSeats } from "@/components/pick-ban/pick-ban-model";
import en from "@/i18n/messages/en.json";
import type { Encounter } from "@/types/encounter.types";
import type { PickBanResolvedStep, PickBanSession, PickBanState } from "@/types/tournament.types";

import { PregameStage } from "./PregameStage";
import { derivePregameLoop } from "./pregameRoom.model";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const HOME = 71;
const AWAY = 72;

const encounter = {
  id: 4242,
  best_of: 3,
  teams: [
    { id: HOME, slot: 1, name: "Bright Wolves", seed: 1, score: 1, active: true },
    { id: AWAY, slot: 2, name: "Quiet Foxes", seed: 4, score: 0, active: true }
  ]
} as unknown as Encounter;

/** A `result_loser_first` hero session: G1 opened by the seed opener (HOME), G1 won by HOME. */
function state(round: number, sequence: Partial<PickBanResolvedStep>[]): PickBanState {
  return {
    session: { status: "active", first_team_id: HOME } as PickBanSession,
    readiness: { [HOME]: true, [AWAY]: true },
    sequence: sequence.map((step, index) => ({
      index,
      action: "ban",
      count: 1,
      lifetime: 1,
      ...step
    })),
    submissions: [],
    pool: [],
    current_round: round,
    current_step: null,
    current_step_index: null,
    acting_team_ids: [],
    is_complete: false
  } as unknown as PickBanState;
}

let root: Root | null = null;
let host: HTMLDivElement | null = null;

afterEach(() => {
  act(() => root?.unmount());
  host?.remove();
  root = null;
  host = null;
});

function render(
  hero: PickBanState,
  props: Partial<ComponentProps<typeof PregameStage>> = {}
): HTMLDivElement {
  const map = { ...state(1, []), session: null, reason: "not_configured" } as PickBanState;
  host ??= document.body.appendChild(document.createElement("div"));
  root ??= createRoot(host);
  act(() =>
    root!.render(
      <NextIntlClientProvider locale="en" messages={en}>
        <PregameStage
          encounter={encounter}
          loop={derivePregameLoop(encounter, map, hero)}
          kind="hero"
          series={[]}
          bans={new Map()}
          seriesScore={null}
          viewerTeamId={null}
          seats={pickBanSeats(encounter.teams)}
          itemsById={{}}
          sideLabels={[]}
          playing={null}
          notice={null}
          actions={null}
          scrim
          returnTo="/tournaments/x"
          {...props}
        />
      </NextIntlClientProvider>
    )
  );
  return host;
}

/** The round's steps as the stage lists them, in order. */
function steps(hero: PickBanState): string[] {
  return [...render(hero).querySelectorAll("[data-pick-ban-step]")].map(
    (step) => step.textContent ?? ""
  );
}

describe("PregameStage", () => {
  it("lists the current round's steps from its opener: the seed opener in round 1, G1's loser in round 2", () => {
    const roundOne = [
      { round: 1, actors: [HOME] },
      { round: 1, actors: [AWAY] }
    ];
    const roundTwo = [
      { round: 2, actors: [AWAY] },
      { round: 2, actors: [HOME] }
    ];
    expect(steps(state(1, roundOne))).toEqual([
      expect.stringContaining("Bright Wolves"),
      expect.stringContaining("Quiet Foxes")
    ]);
    expect(steps(state(2, [...roundOne, ...roundTwo]))).toEqual([
      expect.stringContaining("Quiet Foxes"),
      expect.stringContaining("Bright Wolves")
    ]);
  });

  it("puts the tournament's cover behind the page, and never the map its card already shows", () => {
    const playing = { name: "Samoa", picture: "/samoa.jpg" };
    const sources = (tournament: object | null) => {
      const stage = render(state(1, []), {
        encounter: { ...encounter, tournament } as unknown as Encounter,
        playing
      });
      const of = (selector: string) =>
        [...stage.querySelectorAll(`${selector} img`)].map((img) =>
          decodeURIComponent(img.getAttribute("src") ?? "")
        );
      return { page: of("[data-object-backdrop]"), card: of('[data-series-map="now"]') };
    };
    const onCard = [expect.stringContaining("samoa.jpg")];
    const crumbs = { id: 1, slug: "cup", name: "Cup" };

    expect(sources({ ...crumbs, cover_image_url: "/cover.png" })).toEqual({
      page: [expect.stringContaining("cover.png")],
      card: onCard
    });
    expect(sources({ ...crumbs, cover_image_url: null })).toEqual({ page: [], card: onCard });
    expect(sources(null)).toEqual({ page: [], card: onCard });
  });
});
