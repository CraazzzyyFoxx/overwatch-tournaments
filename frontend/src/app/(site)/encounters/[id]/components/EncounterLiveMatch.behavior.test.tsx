// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { ApiError } from "@/lib/api/error";
import type { Encounter } from "@/types/encounter.types";
import type { EncounterLive, EncounterLiveState } from "@/types/stream.types";

import EncounterLiveMatch from "./EncounterLiveMatch";

const { getEncounterLive, refresh } = vi.hoisted(() => ({ getEncounterLive: vi.fn(), refresh: vi.fn() }));
vi.mock("@/services/stream.service", () => ({ default: { getEncounterLive } }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh }) }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const series = (status = "open", discipline = "overwatch") =>
  ({
    id: 7,
    tournament_id: 88,
    discipline,
    status,
    tournament: { id: 88, status: "live", flow_nodes: [] },
    teams: [
      { id: 10, slot: 1, team_id: 1, name: "Alpha" },
      { id: 20, slot: 2, team_id: 2, name: "Beta" }
    ]
  }) as unknown as Encounter;

const state = (changes: Partial<EncounterLiveState> = {}): EncounterLiveState => ({
  map: "Ilios",
  time: 300,
  round: 2,
  finished: false,
  // The log's first team is the second one of the match.
  sides: [
    { team_id: 2, score: 1, kills: 2, ready: [] },
    { team_id: 1, score: 0, kills: 8, ready: ["Ann", "Bob"] }
  ],
  feed: [
    { at: 61, team_id: 1, player: "Ann", victim: "Cid" },
    { at: 299, team_id: 2, player: "Dan", victim: "Bob" }
  ],
  ...changes
});
const live = (changes: Partial<EncounterLive> = {}): EncounterLive => ({
  delay_s: 120,
  silent_s: 0,
  state: state(),
  ...changes
});

let root: Root;
let host: HTMLElement;
let client: QueryClient;

const tick = async (ms = 0) => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
  // React Query tells the page one timer after the answer.
  await act(async () => {
    await vi.advanceTimersByTimeAsync(1);
  });
};

async function render(encounter = series()) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <EncounterLiveMatch encounter={encounter} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  await tick();
  return host.textContent;
}

beforeEach(() => {
  vi.useFakeTimers();
  getEncounterLive.mockReset().mockResolvedValue(live());
  refresh.mockReset();
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("EncounterLiveMatch", () => {
  it("shows the map in the order of the match's teams, and says how late it is", async () => {
    const text = await render();
    expect(text).toContain("Ilios · round 2");
    expect(text).toContain("Alpha 0, Beta 1");
    expect(text).toContain("8 – 2");
    // 77 % by the formula: rounded to five.
    expect(text).toContain("75% – 25%");
    expect(text).toContain("Ultimate ready: Ann, Bob");
    expect(text).toContain("Shown 2m late");
    // The newest kill first.
    expect([...host.querySelectorAll("li")].map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^4:59.*Dan.*Bob$/),
      expect.stringMatching(/^1:01.*Ann.*Cid$/)
    ]);
  });

  it("draws nothing without a state, and looks again every half a minute", async () => {
    getEncounterLive.mockResolvedValue(live({ silent_s: null, state: null }));
    expect(await render()).toBe("");
    await tick(29_000);
    expect(getEncounterLive).toHaveBeenCalledTimes(1);
    await tick(1_000);
    expect(getEncounterLive).toHaveBeenCalledTimes(2);

    getEncounterLive.mockResolvedValue(live());
    await tick(30_000);
    expect(host.textContent).toContain("Ilios");
    getEncounterLive.mockClear();
    await tick(10_000);
    expect(getEncounterLive).toHaveBeenCalledTimes(2);
  });

  it("asks nothing once the series is over", async () => {
    expect(await render(series("completed"))).toBe("");
    await tick(60_000);
    expect(getEncounterLive).not.toHaveBeenCalled();
  });

  it("says so when the lobby has been silent for half a minute", async () => {
    getEncounterLive.mockResolvedValue(live({ silent_s: 29 }));
    expect(await render()).not.toContain("No news");
    getEncounterLive.mockResolvedValue(live({ silent_s: 30 }));
    await tick(5_000);
    expect(host.textContent).toContain("No news from the lobby. This is the last we know.");
  });

  it("ages the last answer while the server does not answer, and drops it after sixteen minutes", async () => {
    getEncounterLive.mockResolvedValue(live({ silent_s: 10 }));
    await render();
    getEncounterLive.mockRejectedValue(new TypeError("Failed to fetch"));
    await tick(15_000);
    expect(host.textContent).not.toContain("No news");
    await tick(10_000);
    expect(host.textContent).toContain("No news from the lobby.");
    // 120 of delay and 10 of silence were behind it when it came.
    await tick(800_000);
    expect(host.textContent).toContain("Ilios");
    await tick(10_000);
    expect(host.textContent).toBe("");

    getEncounterLive.mockResolvedValue(live());
    await tick(5_000);
    expect(host.textContent).toContain("Ilios");
    expect(host.textContent).not.toContain("No news");
  });

  it.each([403, 404])("hides at once when the answer is %i", async (status) => {
    await render();
    getEncounterLive.mockRejectedValue(new ApiError(status, []));
    await tick(5_000);
    expect(host.textContent).toBe("");

    // A failure after it says nothing about whether the viewer may see it again.
    for (const failure of [new TypeError("Failed to fetch"), new ApiError(500, [])]) {
      getEncounterLive.mockRejectedValue(failure);
      await tick(30_000);
      expect(host.textContent).toBe("");
    }
    getEncounterLive.mockResolvedValue(live());
    await tick(30_000);
    expect(host.textContent).toContain("Ilios");
  });

  it("can be folded away, and tells a screen reader only of silence and the end", async () => {
    await render();
    const status = () => [...host.querySelectorAll("[role=status], [aria-live]")].map((node) => node.textContent?.trim());
    expect(status()).toEqual([""]);
    getEncounterLive.mockResolvedValue(live({ silent_s: 30 }));
    await tick(5_000);
    expect(status()).toEqual(["No news from the lobby. This is the last we know."]);
    getEncounterLive.mockResolvedValue(live({ state: state({ finished: true }) }));
    await tick(5_000);
    expect(status()).toEqual(["The map is over."]);

    const fold = host.querySelector("button")!;
    expect([fold.textContent, fold.getAttribute("aria-expanded")]).toEqual(["Map in play", "true"]);
    act(() => fold.click());
    expect(fold.getAttribute("aria-expanded")).toBe("false");
    expect(host.textContent).toBe("Map in play");
    act(() => fold.click());
    expect(host.textContent).toContain("Ilios");
  });

  it("shows no chance without kills, nor for a game that has no formula", async () => {
    const [two, one] = state().sides;
    getEncounterLive.mockResolvedValue(
      live({ state: state({ sides: [{ ...two, kills: 0 }, { ...one, kills: 0 }], feed: [] }) })
    );
    expect(await render()).toContain("Alpha 0, Beta 1");
    expect(host.textContent).not.toMatch(/Chance|Kills|kills/);

    getEncounterLive.mockResolvedValue(live());
    expect(await render(series("open", "dota2"))).not.toContain("Chance");
  });

  it("never calls a map that is still played decided", async () => {
    const [two, one] = state().sides;
    getEncounterLive.mockResolvedValue(live({ state: state({ sides: [two, { ...one, kills: 60 }] }) }));
    expect(await render()).toContain("95% – 5%");
  });

  it("refreshes the page once when the map it follows ends", async () => {
    await render();
    getEncounterLive.mockResolvedValue(live({ silent_s: 300, state: state({ finished: true }) }));
    await tick(5_000);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(host.textContent).toContain("The map is over.");
    // Silence after the end is no news, and who would win is known.
    expect(host.textContent).not.toMatch(/No news|Chance|Ultimate/);
    await tick(20_000);
    expect(refresh).toHaveBeenCalledTimes(1);
  });

  it("does not refresh a page opened after the end", async () => {
    getEncounterLive.mockResolvedValue(live({ state: state({ finished: true }) }));
    await render();
    await tick(10_000);
    expect(refresh).not.toHaveBeenCalled();
  });
});
