import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { MissingPage } from "@/components/site/MissingPage";
import { ApiError } from "@/lib/api/error";
import { formatterFor } from "@/lib/datetime/formatter";

import EncounterPage, { generateMetadata } from "./page";

const { getMatch } = vi.hoisted(() => ({ getMatch: vi.fn() }));

vi.mock("@/lib/datetime/server", () => ({ getFormatter: async () => formatterFor("en", "UTC") }));
vi.mock("@/services/encounter.service", () => ({ default: { getMatch } }));
vi.mock("next-intl/server", () => ({
  getTranslations: async () => (key: string, values?: Record<string, unknown>) =>
    values ? `${values.home} vs ${values.away}` : key
}));

beforeEach(() => {
  getMatch.mockReset();
});

describe("a map that is not there", () => {
  const params = Promise.resolve({ id: "99999999" });

  it("is the missing page for an address that is no id, without asking the API", async () => {
    const noId = Promise.resolve({ id: "abc" });

    expect((await EncounterPage({ params: noId })).type).toBe(MissingPage);
    expect(await generateMetadata({ params: noId })).toEqual({});
    expect(getMatch).not.toHaveBeenCalled();
  });

  it("is the missing page when the API says 404, and an error when the API fails", async () => {
    getMatch.mockRejectedValue(new ApiError(404, [{ msg: "Match not found", code: "not_found" }]));
    expect((await EncounterPage({ params })).type).toBe(MissingPage);
    expect(await generateMetadata({ params })).toEqual({});

    const outage = new ApiError(503, [{ msg: "Service unavailable", code: "unavailable" }]);
    getMatch.mockRejectedValue(outage);
    await expect(EncounterPage({ params })).rejects.toBe(outage);
  });
});

describe("match page metadata", () => {
  it("names the participations by their snapshots, in seat order, after the source teams are gone", async () => {
    getMatch.mockResolvedValue({
      map: null,
      participants: [
        {
          encounter_team_id: 2,
          slot: 2,
          name: "Archived B",
          tournament_team_id: null,
          team_facts: {}
        },
        {
          encounter_team_id: 1,
          slot: 1,
          name: "Archived A",
          tournament_team_id: null,
          team_facts: {}
        }
      ]
    });
    const metadata = await generateMetadata({ params: Promise.resolve({ id: "7" }) });
    expect(metadata.title).toContain("Archived A vs Archived B");
    expect(metadata.description).toBe("Archived A vs Archived B");
  });
});

describe("match page header", () => {
  const render = async (
    parent: { name: string; image_path: string | null } | null,
    encounter: Record<string, unknown> | null = null
  ) => {
    getMatch.mockResolvedValue({
      workspace_id: 1,
      discipline: "lol",
      map: { id: 5, name: "Howling Abyss", image_path: "/maps/abyss.png", parent },
      map_index: 1,
      duration_s: 1800,
      log_name: null,
      raw_status: null,
      raw_available: false,
      encounter,
      participants: [
        { encounter_team_id: 1, slot: 1, name: "Blue", tournament_team_id: null, team_facts: {} },
        { encounter_team_id: 2, slot: 2, name: "Red", tournament_team_id: null, team_facts: {} }
      ]
    });
    const page = await EncounterPage({ params: Promise.resolve({ id: "3" }) });
    const html = renderToStaticMarkup(<QueryClientProvider client={new QueryClient()}>{page}</QueryClientProvider>);
    // Past the backdrop, which is the map's own picture: neither team has a logo, so an image here is the mode's badge.
    return html.slice(html.indexOf("<header"));
  };

  it("shows a map without a mode by its name and paints no image for the missing mode", async () => {
    const html = await render(null);

    expect(html).toContain("Howling Abyss");
    expect(html).not.toContain("<img");
  });

  it("opens a mix's match, which has no tournament to link to", async () => {
    const html = await render(null, { id: 9, tournament_id: null, tournament: null, stage: null, stage_item: null });
    expect(html).toContain("Howling Abyss");
    expect(html).not.toContain("/tournaments/");
    expect(html).not.toContain("/encounters/");
  });

  it("paints no image for a mode that has none", async () => {
    expect(await render({ name: "Escort", image_path: null })).not.toContain("<img");
  });

  it("badges the map with its mode's image", async () => {
    const html = await render({ name: "Escort", image_path: "/modes/escort.png" });

    // The name stands right beside the picture, so the picture is decorative.
    expect(html).toMatch(/<img[^>]*escort/);
    expect(html).toContain("Escort");
  });
});
