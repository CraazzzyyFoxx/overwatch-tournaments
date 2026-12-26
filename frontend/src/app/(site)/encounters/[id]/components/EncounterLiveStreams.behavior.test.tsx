// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import type { Encounter } from "@/types/encounter.types";
import type { StreamEntry } from "@/types/stream.types";

import EncounterLiveStreams from "./EncounterLiveStreams";

const getTournamentStreams = vi.hoisted(() => vi.fn());
vi.mock("@/services/stream.service", () => ({ default: { getTournamentStreams } }));

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const series = (status: string, tournamentStatus = "live") =>
  ({
    id: 1,
    tournament_id: 88,
    status,
    // As the encounter read nests it: the nodes are not asked for, so the list is empty.
    tournament: { id: 88, status: tournamentStatus, flow_nodes: [] },
    teams: [
      { id: 10, slot: 1, team_id: 1, name: "Alpha" },
      { id: 20, slot: 2, team_id: 2, name: "Beta" }
    ]
  }) as unknown as Encounter;

const stream = (name: string, team: number | null, viewers: number, live = true): StreamEntry => ({
  platform: "twitch",
  channel: name,
  url: `https://twitch.tv/${name}`,
  live,
  title: null,
  game_name: null,
  viewer_count: viewers,
  thumbnail_url: null,
  started_at: null,
  player: { id: viewers, name, avatar_url: null, team: team === null ? null : { id: team, name: `Team ${team}` } }
});

let root: Root;
let host: HTMLElement;

async function render(encounter: Encounter) {
  await act(async () => {
    root.render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <EncounterLiveStreams encounter={encounter} />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  return [...host.querySelectorAll("a")].map((link) => `${link.getAttribute("href")} ${link.target}`);
}

beforeEach(() => {
  vi.useFakeTimers();
  getTournamentStreams.mockReset().mockResolvedValue({
    official: [stream("official", null, 500)],
    participants: [
      stream("quiet", 1, 3),
      stream("busy", 2, 64),
      stream("elsewhere", 3, 90),
      stream("teamless", null, 80),
      stream("gone", 1, 70, false)
    ],
    cast: null
  });
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.useRealTimers();
});

describe("EncounterLiveStreams", () => {
  it("lists only the live players of the two teams, busiest first, each opening the channel in a new tab", async () => {
    expect(await render(series("open"))).toEqual(["https://twitch.tv/busy _blank", "https://twitch.tv/quiet _blank"]);
    expect(host.textContent).toContain("Team 2");
    expect(host.textContent).toContain("64 watching");
  });

  it("asks again every minute until the series is over, then draws nothing", async () => {
    await render(series("open"));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(getTournamentStreams).toHaveBeenCalledTimes(2);

    getTournamentStreams.mockClear();
    expect(await render(series("completed"))).toEqual([]);
    await act(async () => {
      await vi.advanceTimersByTimeAsync(120_000);
    });
    expect(getTournamentStreams).not.toHaveBeenCalled();
    expect(host.textContent).toBe("");
  });

  it("asks nothing outside a tournament being played", async () => {
    expect(await render(series("open", "archived"))).toEqual([]);
    expect(getTournamentStreams).not.toHaveBeenCalled();
  });
});
