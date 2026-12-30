import {
  CharacterLeaderboardResponse,
  MapStatsResponse,
  PlayerLeaderboardRow,
  PlayerSort,
  SeasonLeaderboard,
  StatRecord,
  TournamentDivisionStatistics,
  TournamentStatistics,
  TournamentOverall,
  PlayerStatistics
} from "@/types/statistics.types";
import type { CharacterPlaytime } from "@/types/user.types";
import { apiFetch } from "@/lib/api/fetch";
import type { WorkspaceAxis } from "@/lib/site/discipline-scope";
import { PaginatedResponse } from "@/types/pagination.types";

// Platform aggregates (totals, champions, win rates, per-tournament history)
// move when a tournament or a parsed log lands, not per request. Server-side
// reads are held in the Next Data Cache for this long (seconds), so a homepage
// or /statistics render that misses the nginx cache costs a React render, not
// a gateway round-trip per section. The body is the same for every viewer
// (`asViewer` is the exception): skipAuth keeps Authorization out of the request
// and out of the Data Cache key, leaving one entry per URL (workspace_id). With
// the bearer in the key, a forged session cookie minted a fresh entry on every
// render. Client (react-query) fetches ignore the `next` option.
const STATS_TTL_SECONDS = 60;

interface StatsOpts {
  workspaceId?: number | "all";
  skipWorkspace?: boolean;
}

interface BoardOpts extends StatsOpts {
  /** Read with the viewer's session, uncached: a hidden community's boards are empty to anyone outside it. */
  asViewer?: boolean;
}

function buildWorkspaceOpts(opts?: StatsOpts) {
  return {
    skipWorkspace: opts?.skipWorkspace,
    skipAuth: true,
    query: opts?.workspaceId != null ? { workspace_id: opts.workspaceId } : undefined,
    next: { revalidate: STATS_TTL_SECONDS },
  };
}

/** A player leaderboard (`/statistics/{champion,winrate}`): one game's, or every game's when `discipline` is `null`
 *  (spec §6.5; the param is then omitted). */
function playerLeaderboard(
  path: string,
  discipline: string | null,
  opts?: BoardOpts
): Promise<PaginatedResponse<PlayerStatistics>> {
  const base = buildWorkspaceOpts(opts);
  return apiFetch(path, {
    ...base,
    ...(opts?.asViewer ? { skipAuth: false, next: undefined, cache: "no-store" as const } : {}),
    query: { ...base.query, discipline, sort: "value", order: "desc" },
  }).then((res) => res.json());
}

export default class statisticsService {
  static async getTournaments(opts?: StatsOpts): Promise<TournamentStatistics[]> {
    return apiFetch("/api/v1/tournaments/statistics/history", buildWorkspaceOpts(opts)).then(
      (res) => res.json()
    );
  }

  /** One game's per-tournament average division by its own rated roles: the game is explicit, never defaulted. */
  static async getTournamentsDivision(
    discipline: string,
    opts?: StatsOpts
  ): Promise<TournamentDivisionStatistics[]> {
    const base = buildWorkspaceOpts(opts);
    return apiFetch("/api/v1/tournaments/statistics/division", {
      ...base,
      query: { ...base.query, discipline },
    }).then((res) => res.json());
  }

  static async getOverallStatistics(opts?: StatsOpts): Promise<TournamentOverall> {
    return apiFetch("/api/v1/tournaments/statistics/overall", buildWorkspaceOpts(opts)).then(
      (res) => res.json()
    );
  }

  static async getChampions(discipline: string | null, opts?: BoardOpts): Promise<PaginatedResponse<PlayerStatistics>> {
    return playerLeaderboard("/api/v1/statistics/champion", discipline, opts);
  }

  static async getTopWinratePlayers(
    discipline: string | null,
    opts?: BoardOpts
  ): Promise<PaginatedResponse<PlayerStatistics>> {
    return playerLeaderboard("/api/v1/statistics/winrate", discipline, opts);
  }

  /** The all-time players table: every game's, or one game's; `query` filters it without renumbering the ranks. */
  static async getPlayers(
    discipline: string | null,
    { sort, query, page, perPage }: { sort: PlayerSort; query: string; page: number; perPage: number },
    opts?: StatsOpts
  ): Promise<PaginatedResponse<PlayerLeaderboardRow>> {
    const base = buildWorkspaceOpts(opts);
    return apiFetch("/api/v1/statistics/players", {
      ...base,
      query: { ...base.query, discipline, sort, order: "desc", query: query || undefined, page, per_page: perPage },
    }).then((res) => res.json());
  }

  /** One calendar year's ranking by points for places; without a `year` the latest one. */
  static async getSeason(
    discipline: string | null,
    { year, query, page, perPage }: { year: number | null; query: string; page: number; perPage: number },
    opts?: StatsOpts
  ): Promise<SeasonLeaderboard> {
    const base = buildWorkspaceOpts(opts);
    return apiFetch("/api/v1/statistics/season", {
      ...base,
      query: { ...base.query, discipline, year, query: query || undefined, page, per_page: perPage },
    }).then((res) => res.json());
  }

  /** All-time records in their fixed order; one game's log-based ones only when `discipline` names it. */
  static async getRecords(discipline: string | null, opts?: StatsOpts): Promise<{ records: StatRecord[] }> {
    const base = buildWorkspaceOpts(opts);
    return apiFetch("/api/v1/statistics/records", {
      ...base,
      query: { ...base.query, discipline },
    }).then((res) => res.json());
  }

  /** One game's finished games per map, grouped by mode. */
  static async getMaps(discipline: string, opts?: StatsOpts): Promise<MapStatsResponse> {
    return apiFetch(
      `/api/v1/statistics/${encodeURIComponent(discipline)}/maps`,
      buildWorkspaceOpts(opts)
    ).then((res) => res.json());
  }

  /** One game's characters by share of observed playtime, most played first. */
  static async getCharacterPlaytime(
    discipline: string,
    {
      axis,
      page = 1,
      perPage = 10,
      userId = "all",
      tournamentId = null,
      signal
    }: {
      axis: WorkspaceAxis;
      page?: number;
      perPage?: number;
      userId?: number | "all";
      tournamentId?: number | null;
      signal?: AbortSignal;
    }
  ): Promise<PaginatedResponse<CharacterPlaytime>> {
    return apiFetch(`/api/v1/statistics/${encodeURIComponent(discipline)}/characters/playtime`, {
      signal,
      // A tournament-scoped read is gated on the viewer (a hidden tournament 404s anonymously), so it carries identity;
      // the unscoped community read is the same for everyone and stays anonymous (one Data Cache entry per URL).
      skipAuth: tournamentId == null,
      query: {
        page,
        per_page: perPage,
        user_id: userId,
        tournament_id: tournamentId ?? undefined,
        sort: "playtime",
        order: "desc",
        workspace_id: axis,
      },
      next: { revalidate: STATS_TTL_SECONDS },
    }).then((res) => res.json());
  }

  /** One character's player leaderboard; a character of another game is a 404. */
  static async getCharacterLeaderboard(
    discipline: string,
    entityId: number,
    {
      axis,
      stat,
      tournamentId,
      page = 1,
      perPage = 50,
      signal
    }: {
      axis: WorkspaceAxis;
      /** The ordering stat; absent = the server's default ranking. */
      stat?: string;
      tournamentId?: number | null;
      page?: number;
      perPage?: number;
      signal?: AbortSignal;
    }
  ): Promise<CharacterLeaderboardResponse> {
    return apiFetch(
      `/api/v1/statistics/${encodeURIComponent(discipline)}/characters/${entityId}/leaderboard`,
      {
        signal,
        query: {
          tournament_id: tournamentId ?? undefined,
          stat,
          page,
          per_page: perPage,
          workspace_id: axis,
        },
      }
    ).then((res) => res.json());
  }
}
