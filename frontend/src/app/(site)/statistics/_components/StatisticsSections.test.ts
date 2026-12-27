// @vitest-environment happy-dom
import { createElement, type ReactNode } from "react";
import { prerender } from "react-dom/static";
import { createTranslator, NextIntlClientProvider } from "next-intl";
import { beforeEach, describe, expect, it, vi } from "vitest";

import messages from "@/i18n/messages/ru.json";
import { formatterFor } from "@/lib/datetime/formatter";
import type {
  MapStatsResponse,
  PlayerLeaderboardRow,
  SeasonLeaderboard,
  SeasonLeaderboardRow,
  StatRecord
} from "@/types/statistics.types";
import { MapsSection } from "./MapsSection";
import { PlayersSection } from "./PlayersSection";
import { MapRecordsSection, RecordsSection } from "./RecordsSection";
import { SeasonSection } from "./SeasonSection";
import type { StatisticsParams } from "./statistics.model";

const reads = vi.hoisted(() => ({ getPlayers: vi.fn(), getRecords: vi.fn(), getMaps: vi.fn(), getSeason: vi.fn() }));

vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: "ru", messages, namespace: namespace as never })
}));
vi.mock("@/lib/datetime/server", () => ({ getFormatter: async () => formatterFor("ru", "UTC") }));
vi.mock("@/lib/site/tenant-host", () => ({ isTenantHost: async () => false }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: () => undefined, push: () => undefined, refresh: () => undefined }),
  usePathname: () => "/statistics",
  useSearchParams: () => new URLSearchParams()
}));
vi.mock("@/services/statistics.service", () => ({ default: reads }));

async function render(node: ReactNode): Promise<HTMLElement> {
  const { prelude } = await prerender(
    createElement(NextIntlClientProvider, { locale: "ru", messages, timeZone: "UTC" }, node)
  );
  const root = document.createElement("div");
  root.innerHTML = await new Response(prelude).text();
  return root;
}

/** ICU separators (narrow no-break spaces) read as plain spaces. */
const text = (root: HTMLElement) => (root.textContent ?? "").replace(/[\u00a0\u202f]/g, " ");

const row = (patch: Partial<PlayerLeaderboardRow>): PlayerLeaderboardRow => ({
  rank: 1,
  id: 1,
  display: { name: "Fox", tag: "#2130", canonical: "Fox#2130", snapshot: null },
  avatar_url: null,
  titles: 4,
  tournaments: 20,
  maps_won: 120,
  maps_lost: 40,
  winrate: 0.75,
  low_sample: false,
  ...patch
});

const record = (patch: Partial<StatRecord> & Pick<StatRecord, "code" | "value">): StatRecord => ({
  player: null,
  team: null,
  opponent: null,
  tournament: null,
  encounter_id: null,
  match_id: null,
  map: null,
  score: null,
  duration_s: null,
  started_at: null,
  ended_at: null,
  relative: null,
  of_total: null,
  ...patch
});

const seasonRow = (rank: number, id: number, name: string, points: number): SeasonLeaderboardRow => ({
  rank,
  id,
  display: { name, tag: "#2130", canonical: `${name}#2130`, snapshot: null },
  avatar_url: null,
  points,
  tournaments: 19,
  titles: 1,
  podiums: 8,
  counted: []
});

const season = (patch: Partial<SeasonLeaderboard>): SeasonLeaderboard => ({
  year: 2026,
  years: [2026],
  page: 1,
  per_page: 20,
  total: 1,
  results: [seasonRow(1, 1, "Fox", 510)],
  ...patch
});
const noSeason = season({ total: 0, years: [], results: [] });
const table = (patch: Partial<StatisticsParams>): StatisticsParams => ({
  board: "season",
  year: null,
  sort: "titles",
  query: "",
  page: 1,
  ...patch
});

describe("statistics almanac sections", () => {
  beforeEach(() => {
    for (const read of Object.values(reads)) read.mockReset();
    reads.getSeason.mockResolvedValue(season({}));
  });

  it("ranks players with medals, the real rank past them and greyed low-sample win rates", async () => {
    reads.getPlayers.mockResolvedValue({
      page: 1,
      per_page: 20,
      total: 2,
      results: [
        row({}),
        row({ rank: 4, id: 2, display: { name: "Newbie", tag: null, canonical: "Newbie", snapshot: null }, titles: 0, tournaments: 2, low_sample: true })
      ]
    });
    const root = await render(await PlayersSection({ discipline: null, params: table({ board: "all" }), search: {} }));

    expect(text(root)).toContain("Fox#2130");
    expect(text(root)).toContain("#4");
    expect(text(root)).toContain("120–40");
    expect(root.querySelector('a[href="/users/Fox-2130"]')).not.toBeNull();
    expect(root.querySelector('th[aria-sort="descending"]')?.textContent).toBe(messages.statistics.players.col.titles);
    // The phone's own sort links reach every column, those its table hides too.
    const phoneSort = root.querySelector(`nav[aria-label="${messages.statistics.players.sortBy}"]`)!;
    expect([...phoneSort.querySelectorAll("a")].map((link) => link.getAttribute("href"))).toEqual([
      "/statistics?board=all",
      "/statistics?sort=tournaments",
      "/statistics?sort=maps_won",
      "/statistics?sort=winrate"
    ]);
    expect(root.querySelector(`[title="${messages.statistics.players.lowSample}"]`)).not.toBeNull();
  });

  it("opens the table on the season, the all-time board one tab away", async () => {
    const root = await render(await PlayersSection({ discipline: null, params: table({}), search: { page: "3" } }));
    expect(reads.getPlayers).not.toHaveBeenCalled();
    expect(root.querySelector('a[aria-current="page"]')?.textContent).toBe("Сезон 2026");
    expect(root.querySelector('a[href="/statistics?board=all"]')?.textContent).toBe(messages.statistics.players.allTime);
    expect(text(root.querySelector("tbody")!)).toContain("510");
  });

  it("shows the all-time table, without a choice, when there is no season or it could not be read", async () => {
    reads.getPlayers.mockResolvedValue({ page: 1, per_page: 20, total: 1, results: [row({})] });
    for (const read of [
      () => reads.getSeason.mockResolvedValue(noSeason),
      () => reads.getSeason.mockRejectedValue(new Error("500"))
    ]) {
      read();
      const root = await render(await PlayersSection({ discipline: null, params: table({}), search: {} }));
      expect(text(root)).toContain("120–40");
      expect(root.querySelector(`nav[aria-label="${messages.statistics.players.boards}"]`)).toBeNull();
    }
  });

  it("says a search matched nobody instead of an empty table, on either board", async () => {
    reads.getPlayers.mockResolvedValue({ page: 1, per_page: 20, total: 0, results: [] });
    reads.getSeason.mockImplementation(async (_game: string | null, { query }: { query: string }) =>
      query ? season({ total: 0, results: [] }) : season({})
    );
    for (const params of [table({ query: "zz" }), table({ board: "all", sort: "winrate", query: "zz" })]) {
      const root = await render(await PlayersSection({ discipline: "overwatch", params, search: {} }));
      expect(root.querySelector("table")).toBeNull();
      expect(text(root)).toContain(messages.statistics.players.notFoundTitle);
      expect(root.querySelector("nav")).not.toBeNull();
    }
  });

  it("falls back to the last page when the address names one past the end", async () => {
    const paged = async (_game: string | null, { page }: { page: number }) =>
      season(page > 2 ? { page, total: 22, results: [] } : { page, total: 22 });
    reads.getSeason.mockImplementation(paged);
    const root = await render(
      await PlayersSection({ discipline: "overwatch", params: table({ page: 9 }), search: {} })
    );
    expect(text(root)).toContain("Fox#2130");
    expect(root.querySelector('button[aria-current="page"]')?.textContent).toBe("2");

    // Past its end the all-time read counts nobody at all.
    reads.getPlayers.mockImplementation(async (_game: string | null, { page }: { page: number }) =>
      page > 1 ? { page, per_page: 20, total: 0, results: [] } : { page, per_page: 20, total: 1, results: [row({})] }
    );
    const all = await render(
      await PlayersSection({ discipline: null, params: table({ board: "all", page: 9 }), search: {} })
    );
    expect(text(all)).toContain("120–40");
  });

  it("titles the season with its year and offers other years only when there are any", async () => {
    const one = await render(await SeasonSection({ discipline: null, year: null, search: {} }));
    expect(one.querySelector("h2")?.textContent).toBe("Сезон 2026");
    expect(one.querySelector('a[href="/docs/players/season"]')).not.toBeNull();
    expect(one.querySelector('a[href*="season=2026"]')).toBeNull();

    reads.getSeason.mockResolvedValue(season({ year: 2027, years: [2027, 2026] }));
    const two = await render(await SeasonSection({ discipline: null, year: null, search: { sort: "winrate" } }));
    expect(two.querySelector('a[href="/statistics?season=2026&sort=winrate"]')).not.toBeNull();
    expect(two.querySelector('a[aria-current="page"]')?.textContent).toBe("2027");
  });

  it("gives a shared place its own medal and names whoever the podium has no step for", async () => {
    // [the ranks, the crowns, the line under the podium]
    const cases: [number[], number, string | null][] = [
      [[1, 2, 3, 4], 1, null],
      [[1, 1, 3, 4], 2, null],
      [[1, 2, 2, 4], 1, null],
      [[1, 2, 3, 3], 1, "3-е место делит ещё P4."],
      [[1, 1, 1, 1, 1], 3, "1-е место делят ещё P4, P5."],
      [[1, 1, 1, 1, 1, 1, 1], 3, "1-е место делят ещё P4, P5, P6 и другие."],
      [[1, 1], 2, null]
    ];
    for (const [ranks, crowns, line] of cases) {
      const results = ranks.map((rank, index) => seasonRow(rank, index + 1, `P${index + 1}`, 500 - rank));
      reads.getSeason.mockResolvedValue(season({ total: results.length, results }));
      const root = await render(await SeasonSection({ discipline: null, year: null, search: {} }));
      const steps = [...root.querySelectorAll("ol > li")];
      expect(steps.map((step) => Number(step.getAttribute("value")))).toEqual(ranks.slice(0, 3));
      expect(root.querySelectorAll("svg.lucide-crown")).toHaveLength(crowns);
      const shared = text(root).match(/\d-е место .*\./)?.[0] ?? null;
      expect(shared).toBe(line);
    }
  });

  it("draws no season without players, but says when the read failed", async () => {
    reads.getSeason.mockResolvedValue(noSeason);
    expect(await SeasonSection({ discipline: null, year: null, search: {} })).toBeNull();

    reads.getSeason.mockRejectedValue(new Error("500"));
    const failed = await render(await SeasonSection({ discipline: null, year: null, search: {} }));
    expect(text(failed)).toContain(messages.site.state.notEmpty);
  });

  it("formats each record and links where it happened", async () => {
    reads.getRecords.mockResolvedValue({
      records: [
        record({
          code: "biggest_upset",
          value: 412,
          relative: 0.18,
          team: { id: 1, name: "Underdogs" },
          opponent: { id: 2, name: "Favourites" },
          score: [3, 1],
          encounter_id: 77,
          tournament: { id: 5, name: "Cup #5" }
        }),
        record({
          code: "hero_damage",
          value: 18532.4,
          player: { id: 3, display: { name: "Fox", tag: "#2130", canonical: "Fox#2130", snapshot: null } },
          team: { id: 1, name: "Underdogs" },
          opponent: { id: 2, name: "Favourites" },
          map: { id: 8, name: "Ilios", slug: "ilios", image_path: null },
          match_id: 9,
          encounter_id: 77
        }),
        record({ code: "longest_map", value: 1263 })
      ]
    });
    const root = await render(await RecordsSection({ discipline: "overwatch" }));

    expect(text(root)).toContain("−412 SR");
    expect(root.querySelector('a[href="/encounters/77"]')?.textContent).toBe("3:1");
    expect(root.querySelector('a[href="/tournaments/5"]')).not.toBeNull();
    expect(text(root)).toContain("18 532");
    expect(root.querySelector('a[href="/matches/9"]')?.textContent).toBe("Ilios");
    expect(root.querySelector('a[href="/users/Fox-2130"]')?.textContent).toBe("Fox#2130");
    expect(text(root)).toContain("21:03");
    expect(await MapRecordsSection({ discipline: "overwatch" })).toBeNull();
  });

  it("puts a record on the picture of its map, and the rest in the list", async () => {
    const ilios = { id: 8, name: "Ilios", slug: "ilios", image_path: "/ilios.jpg" };
    const onMap = record({ code: "longest_map", value: 1263, map: ilios, match_id: 9 });
    reads.getRecords.mockResolvedValue({ records: [record({ code: "win_streak", value: 18 }), onMap] });
    const list = await render(await RecordsSection({ discipline: "overwatch" }));
    expect(text(list)).toContain("18");
    expect(text(list)).not.toContain("21:03");
    const cards = await render(await MapRecordsSection({ discipline: "overwatch" }));
    expect(cards.querySelectorAll("li")).toHaveLength(1);
    expect(text(cards)).toContain("21:03");
    expect(cards.querySelector('a[href="/matches/9"]')?.textContent).toBe("Ilios");

    reads.getRecords.mockResolvedValue({ records: [onMap] });
    expect(await RecordsSection({ discipline: "overwatch" })).toBeNull();
  });

  it("groups maps by mode with their share, and a dash for an untimed map", async () => {
    const maps: MapStatsResponse = {
      total_games: 12,
      modes: [
        {
          mode: { id: 1, name: "Control", slug: "control", image_path: null },
          games: 10,
          maps: [
            { map: { id: 8, name: "Ilios", slug: "ilios", image_path: null }, games: 6, share: 0.6, avg_duration_s: 612 },
            { map: { id: 9, name: "Oasis", slug: "oasis", image_path: null }, games: 4, share: 0.4, avg_duration_s: null }
          ]
        },
        { mode: null, games: 2, maps: [{ map: { id: 10, name: "Arena", slug: "arena", image_path: null }, games: 2, share: 1, avg_duration_s: 300 }] }
      ]
    };
    reads.getMaps.mockResolvedValue(maps);
    const root = await render(await MapsSection({ discipline: "overwatch" }));

    expect(text(root)).toContain("Control");
    expect(text(root)).toContain("60,0 %");
    expect(text(root)).toContain("10:12");
    expect(text(root)).toContain("—");
    expect(text(root)).toContain(messages.statistics.maps.noMode);
    expect(root.querySelector("details")).toBeNull();
  });

  it("folds the maps past the fifth of a mode", async () => {
    const maps = Array.from({ length: 7 }, (_, index) => ({
      map: { id: index, name: `Map ${index}`, slug: `map-${index}`, image_path: null },
      games: 10 - index,
      share: 0.1,
      avg_duration_s: 300
    }));
    reads.getMaps.mockResolvedValue({ total_games: 49, modes: [{ mode: null, games: 49, maps }] });
    const root = await render(await MapsSection({ discipline: "overwatch" }));
    expect(root.querySelector("summary")?.textContent).toBe("Ещё 2");
    expect(root.querySelectorAll("details tbody tr")).toHaveLength(2);
    expect(root.querySelectorAll("tbody tr")).toHaveLength(6);
  });

  it("shows a load error, not an empty state, when a read fails", async () => {
    reads.getRecords.mockRejectedValue(new Error("404"));
    const root = await render(await RecordsSection({ discipline: null }));
    expect(root.querySelector('[role="status"]')).not.toBeNull();
    expect(text(root)).toContain(messages.site.state.notEmpty);
  });
});
