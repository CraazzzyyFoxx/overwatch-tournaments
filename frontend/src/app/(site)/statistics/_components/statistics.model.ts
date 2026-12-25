import { PLAYER_SORTS, type PlayerSort } from "@/types/statistics.types";

export const PLAYERS_PER_PAGE = 20;
export const SEASON_PER_PAGE = 10;
/** The server refuses an earlier year. */
const FIRST_SEASON = 2026;

/** The page's whole URL state: `season*` is the season ranking's, `sort`/`q`/`page` the all-time table's. */
const URL_PARAMS = ["discipline", "season", "season_q", "season_page", "q", "sort", "page"] as const;
type UrlParam = (typeof URL_PARAMS)[number];
type RawParam = string | string[] | undefined;
export type StatisticsSearch = Partial<Record<UrlParam, RawParam>>;

const first = (value: RawParam) => (Array.isArray(value) ? value[0] : value);

function parsePage(raw: RawParam): number {
  const page = Number(first(raw));
  return Number.isInteger(page) && page > 1 ? page : 1;
}

export interface PlayersParams {
  sort: PlayerSort;
  /** The `?q=` search, trimmed; empty is no search. */
  query: string;
  page: number;
}

/** The players table's URL state; anything unreadable is the default. */
export function parsePlayersParams(raw: StatisticsSearch): PlayersParams {
  const sort = first(raw.sort);
  return {
    sort: PLAYER_SORTS.includes(sort as PlayerSort) ? (sort as PlayerSort) : "titles",
    query: first(raw.q)?.trim() ?? "",
    page: parsePage(raw.page)
  };
}

export interface SeasonParams {
  /** `null` is the latest season, picked by the server. */
  year: number | null;
  query: string;
  page: number;
}

/** The season ranking's URL state; anything unreadable is the default. */
export function parseSeasonParams(raw: StatisticsSearch): SeasonParams {
  const year = Number(first(raw.season));
  return {
    year: Number.isInteger(year) && year >= FIRST_SEASON ? year : null,
    query: first(raw.season_q)?.trim() ?? "",
    page: parsePage(raw.season_page)
  };
}

/** The page's address with `patch` applied; every other known param stays. */
function statisticsHref(raw: StatisticsSearch, patch: Partial<Record<UrlParam, string | null>>): string {
  const params = new URLSearchParams();
  for (const key of URL_PARAMS) {
    const value = key in patch ? patch[key] : first(raw[key]);
    if (value) params.set(key, value);
  }
  const search = params.toString();
  return search ? `/statistics?${search}` : "/statistics";
}

/** A sort header's address: only the players page resets, and the default sort is never written. */
export const playersSortHref = (sort: PlayerSort, raw: StatisticsSearch): string =>
  statisticsHref(raw, { sort: sort === "titles" ? null : sort, page: null });

/** A year's address: only the season page resets. */
export const seasonYearHref = (year: number, raw: StatisticsSearch): string =>
  statisticsHref(raw, { season: String(year), season_page: null });
