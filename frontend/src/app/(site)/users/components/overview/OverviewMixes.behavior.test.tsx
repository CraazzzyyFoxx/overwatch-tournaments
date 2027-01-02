import { createTranslator, NextIntlClientProvider } from "next-intl";
import type { ReactElement } from "react";
import { renderToReadableStream } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { formatterFor } from "@/lib/datetime/formatter";
import type * as CustomGameModule from "@/services/custom-game.service";
import type { MixPlayerRecord } from "@/services/custom-game.service";

import OverviewMixes from "./OverviewMixes";

const playerRecord = vi.hoisted(() => vi.fn());

vi.mock("next/navigation", async () => (await import("@/test/url-navigation")).nextNavigationMock);
vi.mock("next-intl/server", () => ({
  getTranslations: async () => createTranslator({ locale: "en", messages: en })
}));
vi.mock("@/lib/datetime/server", () => ({ getFormatter: async () => formatterFor("en", "UTC") }));
vi.mock("@/services/custom-game.service", async (importOriginal) => ({
  ...(await importOriginal<typeof CustomGameModule>()),
  customGameService: { playerRecord }
}));

const record = (overrides: Partial<MixPlayerRecord> = {}): MixPlayerRecord => ({
  games: 33,
  wins: 22,
  place: 3,
  ranked: 41,
  min_games: 3,
  last: (["win", "win", "loss", "draw", "win"] as const).map((outcome, index) => ({
    outcome,
    custom_game_id: 20 - index,
    mix_name: `Friday ${index}`,
    played_at: "2026-12-26T19:00:00Z"
  })),
  ...overrides
});

async function render(node: ReactElement) {
  const stream = await renderToReadableStream(
    <NextIntlClientProvider locale="en" messages={en} timeZone="UTC">
      {node}
    </NextIntlClientProvider>
  );
  await stream.allReady;
  return new Response(stream).text();
}
const block = (scope: "all" | "workspace" = "all") => (
  <OverviewMixes user={{ id: 5 }} scope={scope} discipline="deadlock" />
);
const text = (html: string) => html.replace(/<!--.*?-->/g, "").replace(/<[^>]*>/g, " ").replace(/\s+/g, " ");

beforeEach(() => {
  // In braces: what a hook returns is run as its cleanup.
  playerRecord.mockReset();
});

describe("OverviewMixes", () => {
  it("says the place, the wins and the last five matches, each a way into its mix", async () => {
    playerRecord.mockResolvedValue(record());
    const html = await render(block());

    expect(playerRecord).toHaveBeenCalledWith(5, "deadlock", "all");
    expect(text(html)).toContain("3 of 41 players");
    expect(text(html)).toContain("22 of 33");
    expect([...html.matchAll(/href="([^"]*)"/g)].map(([, href]) => href)).toEqual([
      "/balancer/mix?view=rating&amp;discipline=deadlock",
      ...[20, 19, 18, 17, 16].map((id) => `/balancer/mix/${id}`)
    ]);
    expect([...html.matchAll(/role="img" aria-label="([^"]*)"/g)].map(([, word]) => word)).toEqual([
      "Win",
      "Win",
      "Loss",
      "Draw",
      "Win"
    ]);
  });

  it("names what is missing for a place while there are too few matches", async () => {
    playerRecord.mockResolvedValue(record({ games: 2, wins: 1, place: null, last: record().last.slice(0, 2) }));
    const html = await render(block());
    expect(text(html)).toContain("2 of the 3 matches needed for the leaderboard.");
    expect(text(html)).not.toContain("of 41 players");
  });

  it("is not there for a player without mixes, nor when the read fails", async () => {
    playerRecord.mockResolvedValue(record({ games: 0, wins: 0, place: null, last: [] }));
    expect(text(await render(block())).trim()).toBe("");
    playerRecord.mockRejectedValue(new Error("503"));
    expect(text(await render(block())).trim()).toBe("");
  });
});
