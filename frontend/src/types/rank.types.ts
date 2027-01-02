import type { Schema } from "@/types/api";

// Rank history — mirrors shared/schemas/rank_collection.py (every game that collects native ranks).

type RankPlatform = "pc" | "console";

export type RankSeries = Schema<"stats.RankSeries">;

export type RankHistoryResponse = Schema<"stats.RankHistoryResponse">;

export type CurrentRank = Schema<"stats.CurrentRank">;

export type CurrentRanksResponse = Schema<"stats.CurrentRanksResponse">;

export interface RankHistoryQuery {
  /** The game whose collector answers (`?discipline=`). */
  discipline: string;
  platform?: RankPlatform;
  /** The collector's role code, as `rpc.stats.rank.user_history` takes it. */
  role?: string;
  socialAccountId?: number;
  dateFrom?: string;
  dateTo?: string;
  granularity?: "raw" | "daily" | "hourly";
}
