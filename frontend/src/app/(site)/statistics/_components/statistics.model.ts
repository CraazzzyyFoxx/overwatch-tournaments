import { PLAYER_SORTS, type PlayerSort } from "@/types/statistics.types";

export const PER_PAGE = 20;
/** The server refuses an earlier year. */
const FIRST_SEASON = 2026;

/** The page's whole URL state: `season` is a year, the rest is the players table's. */
const URL_PARAMS = ["discipline", "season", "board", "q", "sort", "page"] as const;
type UrlParam = (typeof URL_PARAMS)[number];
type RawParam = string | string[] | undefined;
export type StatisticsSearch = Partial<Record<UrlParam, RawParam>>;

/** What the players table ranks: a year by points, or everything ever played by the chosen column. */
export type PlayersBoard = "season" | "all";

export interface StatisticsParams {
  board: PlayersBoard;
  /** `null` is the latest season, picked by the server. */
  year: number | null;
  /** The all-time table's column. */
  sort: PlayerSort;
  /** The `?q=` search, trimmed; empty is no search. */
  query: string;
  page: number;
}

const first = (value: RawParam) => (Array.isArray(value) ? value[0] : value);

/** The page's URL state; anything unreadable is the default. Only the all-time table sorts, so a sort names it. */
export function parseStatisticsParams(raw: StatisticsSearch): StatisticsParams {
  const year = Number(first(raw.season));
  const page = Number(first(raw.page));
  const sort = PLAYER_SORTS.find((known) => known === first(raw.sort));
  return {
    board: sort || first(raw.board) === "all" ? "all" : "season",
    year: Number.isInteger(year) && year >= FIRST_SEASON ? year : null,
    sort: sort ?? "titles",
    query: first(raw.q)?.trim() ?? "",
    page: Number.isInteger(page) && page > 1 ? page : 1
  };
}

/** The page's address with `patch` applied, from the table's first page; every other known param stays. */
function statisticsHref(raw: StatisticsSearch, patch: Partial<Record<UrlParam, string | null>>): string {
  const params = new URLSearchParams();
  for (const key of URL_PARAMS) {
    const value = key in patch ? patch[key] : key === "page" ? null : first(raw[key]);
    if (value) params.set(key, value);
  }
  const search = params.toString();
  return search ? `/statistics?${search}` : "/statistics";
}

export const boardHref = (board: PlayersBoard, raw: StatisticsSearch): string =>
  statisticsHref(raw, { board: board === "all" ? "all" : null, sort: null });

/** A sort header's address; the default sort is said by the board alone. */
export const playersSortHref = (sort: PlayerSort, raw: StatisticsSearch): string =>
  sort === "titles" ? boardHref("all", raw) : statisticsHref(raw, { board: null, sort });

export const seasonYearHref = (year: number, raw: StatisticsSearch): string =>
  statisticsHref(raw, { season: String(year) });
