// @vitest-environment happy-dom
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { NextIntlClientProvider } from "next-intl";
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { makeChapter, makeMoment, makeVod } from "@/test/moments";
import type { StreamVod } from "@/types/stream.types";
import type { TournamentMoment } from "@/types/tournament.types";

import TournamentStreamPage from "./TournamentStreamPage";

const getMoments = vi.fn();
const getTournamentVods = vi.fn();

vi.mock("@/services/tournament.service", () => ({
  default: { getMoments: (...args: unknown[]) => getMoments(...args) }
}));
vi.mock("@/services/stream.service", () => ({
  default: { getTournamentVods: (...args: unknown[]) => getTournamentVods(...args) }
}));
vi.mock("@/hooks/useTournamentClientData", () => ({
  useTournamentQuery: () => ({ data: { id: 88, status: "completed" } })
}));

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean;
}
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const COPY = en.stream.moments;
let container: HTMLDivElement;
let root: Root;

beforeEach(() => {
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(() => {
  act(() => root.unmount());
  container.remove();
});

async function mount(moments: TournamentMoment[], vods: StreamVod[]) {
  getMoments.mockResolvedValue({ moments });
  getTournamentVods.mockResolvedValue({ vods });
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  await act(async () => {
    root.render(
      <QueryClientProvider client={client}>
        <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
          <TournamentStreamPage tournamentId={88} slug="anak-cup" />
        </NextIntlClientProvider>
      </QueryClientProvider>
    );
  });
  // The page mounts the moments' read only after its own: wait for either outcome.
  for (let turn = 0; turn < 20 && container.querySelector('[role="status"]'); turn++) {
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<void>();
      setTimeout(resolve, 0);
      await promise;
    });
  }
}

const button = (text: string) =>
  Array.from(container.querySelectorAll("button")).find((node) => node.textContent === text);
const click = (node: HTMLElement | undefined) => act(async () => node!.click());
const playerSrc = () => container.querySelector("iframe")?.getAttribute("src") ?? null;

describe("the best moments", () => {
  it("plays a moment in the page's player and seeks past a pause", async () => {
    const vod = makeVod("555", { id: 1, team: { id: 10, name: "Alpha" } }, [makeChapter({ pause_s: 70 })]);
    await mount([makeMoment()], [vod]);
    expect(playerSrc()).toBeNull();

    await click(button("Watch 0:21:32"));
    expect(playerSrc()).toContain("video=v555&time=0h21m32s");
    expect(container.textContent).toContain("about 1:10 later");

    const later = button("Watch from 0:22:42");
    await click(later);
    expect(playerSrc()).toContain("time=0h22m42s");
    // Already there: the note would promise another minute.
    expect(container.textContent).not.toContain("about 1:10 later");
    expect(container.contains(document.activeElement) && document.activeElement !== later).toBe(true);
  });

  it("says nothing about a pause when a match row plays the same map", async () => {
    const vod = makeVod("555", { id: 1, team: { id: 10, name: "Alpha" } }, [makeChapter({ pause_s: 70 })]);
    await mount([makeMoment()], [vod]);

    await click(container.querySelector<HTMLElement>('button[aria-label^="Play from"]')!);
    expect(playerSrc()).toContain("time=0h16m40s");
    expect(container.textContent).not.toContain("about 1:10 later");
  });

  it("lists moments without a recording, eight first, each leading to its round", async () => {
    await mount(
      Array.from({ length: 10 }, (_, index) => makeMoment({ match_id: index + 1, round: 2 })),
      []
    );
    const links = () =>
      Array.from(container.querySelectorAll('a[href^="/matches/"]')).map((node) => node.getAttribute("href"));
    expect(container.textContent).toContain(en.stream.page.emptyTitle);
    expect(links()).toHaveLength(8);
    expect(links()[0]).toBe("/matches/1?tab=timeline&round=2");

    await click(button("Show all 10"));
    expect(links()).toHaveLength(10);
  });

  it("keeps the recordings when there are no moments", async () => {
    await mount([], [makeVod("555", { id: 1, team: null })]);
    expect(container.textContent).not.toContain(COPY.title);
    expect(container.textContent).toContain(en.stream.vods.heading);
  });
});
