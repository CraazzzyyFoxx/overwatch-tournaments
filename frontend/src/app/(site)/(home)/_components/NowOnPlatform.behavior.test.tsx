import { createTranslator } from "next-intl";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import en from "@/i18n/messages/en.json";
import { formatterFor } from "@/lib/datetime/formatter";
import type { StreamEntry, TournamentStreams } from "@/types/stream.types";
import type { Tournament } from "@/types/tournament.types";

import { Feature } from "./NowOnPlatform";

const getTournamentStreams = vi.hoisted(() => vi.fn());

vi.mock("next-intl/server", () => ({
  getTranslations: async () => createTranslator({ locale: "en", messages: en })
}));
vi.mock("@/lib/datetime/server", () => ({ getFormatter: async () => formatterFor("en", "UTC") }));
vi.mock("@/services/stream.service", () => ({ default: { getTournamentStreams } }));

const cup = (overrides: Partial<Tournament> = {}) =>
  ({
    id: 88,
    slug: "anak-cup",
    name: "Anak Cup",
    workspace_id: 3,
    discipline: "overwatch",
    status: "live",
    start_date: new Date("2026-12-26T10:00:00Z"),
    end_date: new Date("2026-12-27T22:00:00Z"),
    cover_image_url: "/cover.webp",
    stages: [],
    ...overrides
  }) as unknown as Tournament;

const channel = (name: string, live: boolean | null = true) =>
  ({ platform: "twitch", channel: name, url: `https://twitch.tv/${name}`, live }) as StreamEntry;

const streams = (official: StreamEntry[], participants: StreamEntry[]): TournamentStreams => ({
  official,
  participants,
  cast: null
});

/** The hero's buttons, `text → href`, the main one starred. */
async function buttons(tournament = cup()) {
  const html = renderToStaticMarkup(await Feature({ tournament, winner: null, workspace: undefined }));
  return [...html.matchAll(/<a\b([^>]*)>(.*?)<\/a>/g)]
    .slice(1)
    .map(([, attributes, content]) => {
      const main = attributes.includes("bg-[color:var(--aqt-teal)]") ? "*" : "";
      return `${main}${content.replace(/<[^>]*>/g, "")} → ${/href="([^"]*)"/.exec(attributes)?.[1]}`;
    });
}

const BRACKET = "Bracket → /tournaments/anak-cup/bracket";

beforeEach(() => {
  getTournamentStreams.mockReset();
});

describe("the hero's watch button", () => {
  it("counts the participants on air and leaves the bracket second", async () => {
    getTournamentStreams.mockResolvedValue(streams([channel("cup", false)], [channel("one"), channel("two")]));
    expect(await buttons()).toEqual(["*Watch, 2 live → /tournaments/anak-cup/stream", BRACKET]);
  });

  it("names the broadcast while the official one is live", async () => {
    getTournamentStreams.mockResolvedValue(streams([channel("cup")], [channel("one")]));
    expect(await buttons()).toEqual(["*Watch the broadcast → /tournaments/anak-cup/stream", BRACKET]);
  });

  it("is absent with nobody live, and when the read fails", async () => {
    getTournamentStreams.mockResolvedValueOnce(streams([channel("cup", false)], []));
    expect(await buttons()).toEqual([`*${BRACKET}`]);
    getTournamentStreams.mockRejectedValueOnce(new Error("no answer"));
    expect(await buttons()).toEqual([`*${BRACKET}`]);
  });

  it("does not ask for a tournament that is not being played", async () => {
    getTournamentStreams.mockResolvedValue(streams([], [channel("one")]));
    expect(await buttons(cup({ status: "completed" }))).toEqual([BRACKET]);
    expect(getTournamentStreams).not.toHaveBeenCalled();
  });
});
