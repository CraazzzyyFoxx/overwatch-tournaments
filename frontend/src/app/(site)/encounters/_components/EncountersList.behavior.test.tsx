// @vitest-environment happy-dom
import type { ComponentProps, ReactNode } from "react";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { NextIntlClientProvider } from "next-intl";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type { DisciplineDescriptor } from "@/types/discipline.types";
import type { Encounter } from "@/types/encounter.types";

import { ClosestEncounters, EncountersList } from "./EncountersList";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

vi.mock("next/navigation", async () => (await import("@/test/url-navigation")).nextNavigationMock);
vi.mock("next/link", () => ({
  default: ({ prefetch: _prefetch, ...rest }: ComponentProps<"a"> & { prefetch?: boolean | null }) => <a {...rest} />
}));
// Its reads are its own suite's; here every tournament has nothing to show.
vi.mock("@/hooks/useTournamentPicture", () => ({ useTournamentPicture: () => null }));

const GAMES = new Map([
  ["overwatch", { code: "overwatch", name: "Overwatch", short_name: "OW", icon: null, enabled: true }]
]) as unknown as Map<string, DisciplineDescriptor>;

const CUPS = {
  1: {
    id: 1,
    slug: "winter",
    name: "Winter Cup",
    discipline: "overwatch",
    start_date: "2026-12-19T00:00:00Z",
    end_date: "2026-12-20T00:00:00Z"
  },
  2: {
    id: 2,
    slug: "old",
    name: "Old Cup",
    discipline: "retired",
    start_date: "2019-06-01T00:00:00Z",
    end_date: "2019-06-08T00:00:00Z"
  }
};
const PLAYOFFS = { id: 10, name: "Playoffs", stage_type: "double_elimination" };
const GROUPS = { id: 11, name: "Groups", stage_type: "round_robin" };

const encounter = (id: number, cup: 1 | 2, patch: Record<string, unknown> = {}) =>
  ({
    id,
    tournament_id: cup,
    tournament: CUPS[cup],
    discipline: CUPS[cup].discipline,
    status: "completed",
    round: 1,
    best_of: 3,
    closeness: null,
    is_live: false,
    is_final: false,
    played_at: null,
    scheduled_at: null,
    stage: PLAYOFFS,
    stage_id: 10,
    stage_item_id: 1,
    teams: [
      { id: id * 10 + 1, slot: 1, name: `A${id}`, score: 2, team: null },
      { id: id * 10 + 2, slot: 2, name: `B${id}`, score: 1, team: null }
    ],
    matches: [],
    games: [],
    ...patch
  }) as unknown as Encounter;

let root: Root;
let container: HTMLElement;

beforeEach(() => {
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
});

const render = (node: ReactNode) =>
  act(async () => {
    root.render(
      <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
        {node}
      </NextIntlClientProvider>
    );
  });

/** Every round card on the page: its title, what its header says once, and the matches in it. */
const cards = () =>
  [...container.querySelectorAll("article")].map((card) => ({
    title: card.querySelector("h3")?.textContent,
    meta: card.querySelector("header")?.textContent?.slice(card.querySelector("h3")?.textContent?.length),
    matches: [...card.querySelectorAll("a")].map((link) => link.getAttribute("href"))
  }));

it("draws each tournament once, its rounds as cards named the way the bracket names them", async () => {
  await render(
    <EncountersList
      rows={[
        encounter(1, 1, { round: 4, is_final: true, best_of: 5, played_at: "2026-12-20T18:46:00Z" }),
        encounter(2, 1, { round: 4, is_third_place: true }),
        encounter(3, 1, { round: -2, played_at: "2026-12-20T14:16:00Z" }),
        encounter(4, 1, { round: 1 }),
        encounter(5, 1, { round: -2, played_at: "2026-12-20T14:06:00Z" }),
        encounter(6, 1, { stage: GROUPS, stage_id: 11, stage_item_id: 21, stage_item: { name: "A" }, round: 3 }),
        encounter(7, 1, { stage: GROUPS, stage_id: 11, stage_item_id: 22, stage_item: { name: "B" }, round: 3 }),
        encounter(8, 2, { stage: null, stage_id: null, stage_item_id: null })
      ]}
      games={GAMES}
    />
  );

  expect([...container.querySelectorAll("h2")].map((head) => head.textContent)).toEqual(["Winter Cup", "Old Cup"]);
  expect(container.querySelector("h2 a")?.getAttribute("href")).toBe("/tournaments/winter");
  // The game's mark ("OW", decorative) before its name; an uninstalled game reads as its code.
  expect([...container.querySelectorAll("section > header p")].map((line) => line.textContent)).toEqual([
    "Dec 19 – 20, 2026·OWOverwatch",
    "Jun 1 – 8, 2019·retired"
  ]);
  expect(cards()).toEqual([
    { title: "Playoffs · Grand Final", meta: "December 20 · Bo5", matches: ["/encounters/1"] },
    { title: "Playoffs · Third place", meta: "Bo3", matches: ["/encounters/2"] },
    { title: "Playoffs · LB Round 2", meta: "December 20 · Bo3", matches: ["/encounters/3", "/encounters/5"] },
    { title: "Playoffs · UB Round 1", meta: "Bo3", matches: ["/encounters/4"] },
    { title: "Group A · Round 3", meta: "Bo3", matches: ["/encounters/6"] },
    { title: "Group B · Round 3", meta: "Bo3", matches: ["/encounters/7"] },
    { title: "Round 1", meta: "Bo3", matches: ["/encounters/8"] }
  ]);
});

it("leads a row with its time, its day once the round spans several, or that it is on now", async () => {
  const leading = () =>
    [...container.querySelectorAll("article a")].map((link) => link.nextElementSibling?.textContent);
  await render(<EncountersList rows={[encounter(1, 1, { played_at: "2026-12-20T18:46:00Z" }), encounter(2, 1)]} />);
  // Imported history has no play time of its own: its tournament's dates stand over it.
  expect(leading()).toEqual(["06:46 PM", ""]);

  await render(
    <EncountersList
      rows={[
        encounter(1, 1, { played_at: "2026-12-20T18:46:00Z" }),
        encounter(2, 1, { played_at: "2026-12-19T18:46:00Z" }),
        encounter(3, 1, { status: "pending", is_live: true })
      ]}
    />
  );
  expect(leading()).toEqual(["December 20", "December 19", en.encounters.state.live]);
});

it("names the tournament and the round beside each match when closeness orders them", async () => {
  await render(
    <ClosestEncounters
      rows={[
        encounter(1, 1, { closeness: 1, round: -2, played_at: "2026-12-20T14:16:00Z" }),
        encounter(2, 2, { closeness: 0.9 })
      ]}
    />
  );

  expect(container.querySelector("article")).toBeNull();
  const text = container.textContent ?? "";
  expect(text).toContain("100%");
  expect(text).toContain("Winter CupPlayoffs · LB Round 2 · December 20");
  expect(text).toContain("Old CupPlayoffs · UB Round 1");
});
