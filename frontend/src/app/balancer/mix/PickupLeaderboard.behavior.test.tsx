// @vitest-environment happy-dom

import { NextIntlClientProvider } from "next-intl";
import { act, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import messages from "@/i18n/messages/en.json";

import { MixLeaders, MyMixes, PickupRatingTable } from "./PickupLeaderboard";
import type { RatedPlayer, StatsPeriodKey } from "./pickup-stats";

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function player(index: number, overrides: Partial<RatedPlayer> = {}): RatedPlayer {
  return {
    key: `p:${index}`,
    playerId: index,
    display: { name: `Player${index}`, tag: `#${1000 + index}`, canonical: `Player${index}#${1000 + index}`, snapshot: null },
    games: 20,
    wins: 40 - index,
    losses: index - 20,
    draws: 0,
    winRate: (40 - index) / 20,
    streak: 0,
    streakOpen: false,
    form: [],
    lastPlayedAt: null,
    byRole: null,
    ...overrides
  };
}

const board = (count: number) =>
  Array.from({ length: count }, (_, index) => player(index + 1, { wins: 30 - index, games: 40, winRate: 0.5 }));

const mounts: { root: Root; container: HTMLDivElement }[] = [];

afterEach(() => {
  for (const { root, container } of mounts.splice(0)) {
    act(() => root.unmount());
    container.remove();
  }
});

async function mount(node: ReactNode) {
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  mounts.push({ root, container });
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
        {node}
      </NextIntlClientProvider>
    );
  });
  return container;
}

async function click(node: Element | null | undefined) {
  if (!node) throw new Error("Expected a clickable node");
  await act(async () => {
    node.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
}

function props(ranked: RatedPlayer[], overrides: { viewer?: RatedPlayer | null; period?: StatsPeriodKey; error?: Error[] } = {}) {
  return {
    ranked,
    viewer: overrides.viewer ?? null,
    loading: false,
    error: overrides.error ?? null,
    onRetry: vi.fn(),
    period: overrides.period ?? ("all" as StatsPeriodKey),
    onPeriodChange: vi.fn(),
    allCommunities: false,
    ontology: null
  };
}

const rows = (scope: ParentNode) => [...scope.querySelectorAll("tbody tr")].map((row) => row.textContent ?? "");
const places = (scope: ParentNode) => [...scope.querySelectorAll("ol > li")].map((row) => row.textContent ?? "");
const button = (scope: ParentNode, label: string) =>
  [...scope.querySelectorAll("button")].find((node) => node.textContent?.trim() === label);

describe("MixLeaders", () => {
  it("stands the top three on the podium with their wins and rate, and the next four in rows", async () => {
    const container = await mount(<MixLeaders {...props(board(12))} fullHref="/balancer/mix?view=rating" />);

    const shown = places(container);
    expect(shown).toHaveLength(7);
    expect(shown[0]).toContain("Player1");
    expect(shown[0]).toContain("50% of 40 matches");
    // The figures count up from zero once scrolled to, which happy-dom never does: what they count up to.
    expect([...container.querySelectorAll<HTMLElement>("[data-count]")].map((node) => node.dataset.count)).toEqual([
      "30",
      "29",
      "28"
    ]);
    expect(shown[3]).toContain("4Player4#1004");
    expect(shown[3]).toContain("27/40");
    expect(shown[6]).toContain("Player7");
    // Everybody leads to their profile.
    expect(container.querySelector('ol a[href="/users/Player1-1001"]')).not.toBeNull();
    expect(container.querySelector('ol a[href="/users/Player4-1004"]')).not.toBeNull();
    expect(container.querySelector('a[href="/balancer/mix?view=rating"]')?.textContent).toContain("Full leaderboard");
  });

  it("marks the reader where they stand", async () => {
    const ranked = board(12);
    const onPodium = await mount(<MixLeaders {...props(ranked, { viewer: ranked[1] })} fullHref="#" />);
    expect(places(onPodium).filter((place) => place.includes("You"))).toEqual([expect.stringContaining("Player2")]);
    const inRows = await mount(<MixLeaders {...props(ranked, { viewer: ranked[4] })} fullHref="#" />);
    expect(places(inRows).filter((place) => place.includes("You"))).toEqual([expect.stringContaining("Player5")]);
  });

  it("reports a period change from the segmented control", async () => {
    const shared = props(board(3));
    const container = await mount(<MixLeaders {...shared} fullHref="#" />);

    expect(container.querySelector('[role="radiogroup"]')?.getAttribute("aria-label")).toBe("Results period");
    await click(container.querySelector('[role="radio"]:last-child'));
    expect(shared.onPeriodChange).toHaveBeenCalledWith("7d");
  });

  it("explains an empty board and resets a narrowed period to all time", async () => {
    const shared = props([], { period: "30d" });
    const container = await mount(<MixLeaders {...shared} fullHref="#" />);

    expect(container.textContent).toContain("No qualifying players in this period");
    await click(button(container, "Show all time"));
    expect(shared.onPeriodChange).toHaveBeenCalledWith("all");
  });

  it("offers a retry when the record fails to load", async () => {
    const shared = props([], { error: [new Error("boom")] });
    const container = await mount(<MixLeaders {...shared} fullHref="#" />);

    await click(button(container, "Retry"));
    expect(shared.onRetry).toHaveBeenCalledTimes(1);
  });
});

describe("MyMixes", () => {
  const mine = (
    ranked: RatedPlayer[],
    viewer: RatedPlayer | null,
    onSignIn: (() => void) | null = null,
    onAllTime: (() => void) | null = null
  ) => (
    <MyMixes
      ranked={ranked}
      viewer={viewer}
      loading={false}
      ontology={null}
      onAllTime={onAllTime}
      onSignIn={onSignIn}
    />
  );

  it("tells the reader their place, what the next one takes and who is around them", async () => {
    const ranked = board(20);
    const container = await mount(mine(ranked, ranked[12]));

    expect(container.querySelector("h2")?.textContent).toBe("You in the mixes");
    // One win behind #12: winning it draws level but at a lower rate (19 of 41), so it takes two.
    expect(container.textContent).toContain("13of 20 players2 more wins for place 12");
    expect(container.textContent).toContain("18 of 40");
    expect(places(container).map((place) => place.match(/^\d+/)?.[0])).toEqual(["10", "11", "12", "13", "14", "15", "16"]);
    expect(places(container)[3]).toContain("You");
  });

  it("keeps the list full at the foot of the board, and leaves it out where the podium's rows show it", async () => {
    const ranked = board(20);
    const last = await mount(mine(ranked, ranked[19]));
    expect(places(last)).toHaveLength(7);
    expect(places(last)[6]).toContain("Player20");
    const leader = await mount(mine(ranked, ranked[0]));
    expect(leader.textContent).toContain("nobody is above you");
    expect(places(leader)).toEqual([]);
  });

  it("tells an unranked reader how many matches they still need", async () => {
    const container = await mount(mine(board(3), player(99, { games: 2, wins: 1 })));
    expect(container.textContent).toContain("You have 2 of the 3 matches needed to be ranked.");
  });

  it("does not teach a player the basics because a period is quiet", async () => {
    const onAllTime = vi.fn();
    const container = await mount(mine([], null, null, onAllTime));
    expect(container.querySelector("h2")?.textContent).toBe("You in the mixes");
    expect(container.textContent).toContain("You have not played a mix in this period.");
    await click(button(container, "Show all time"));
    expect(onAllTime).toHaveBeenCalledTimes(1);
  });

  it("explains how to get in to whoever has not played, and signs a guest in", async () => {
    const newcomer = await mount(mine(board(3), null));
    expect(newcomer.querySelector("h2")?.textContent).toBe("How to get into a mix");
    expect(places(newcomer)).toHaveLength(3);
    expect(button(newcomer, "Sign in")).toBeUndefined();

    const onSignIn = vi.fn();
    const guest = await mount(mine([], null, onSignIn));
    await click(button(guest, "Sign in"));
    expect(onSignIn).toHaveBeenCalledTimes(1);
  });
});

describe("PickupRatingTable", () => {
  it("pages a long board and finds a player by name without renumbering them", async () => {
    const container = await mount(<PickupRatingTable {...props(board(60))} />);
    expect(rows(container)).toHaveLength(50);

    const search = container.querySelector<HTMLInputElement>('input[type="search"]');
    await act(async () => {
      const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set;
      setter?.call(search, "player57");
      search?.dispatchEvent(new Event("input", { bubbles: true }));
    });

    const found = rows(container);
    expect(found).toHaveLength(1);
    expect(found[0]).toContain("57");
    expect(found[0]).toContain("Player57#1057");
  });

  it("names a streak for screen readers, and says when it may run past the form window", async () => {
    const container = await mount(
      <PickupRatingTable {...props([player(1, { streak: 3 }), player(2, { streak: -10, streakOpen: true })])} />
    );

    const labels = [...container.querySelectorAll('[role="img"]')].map((node) => node.getAttribute("aria-label"));
    expect(labels).toEqual(["3 consecutive wins", "10 consecutive losses"]);
    expect(rows(container)[1]).toContain("L10+");
  });
});
