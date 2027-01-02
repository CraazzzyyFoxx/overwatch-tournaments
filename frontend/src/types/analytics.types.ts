import type { Narrow, Schema } from "@/types/api";

// ────────────────────────────────────────────────────────────────────────────
// v1 — existing types kept exactly for backwards compatibility.
// ────────────────────────────────────────────────────────────────────────────

export type AlgorithmAnalytics = Schema<"analytics.AnalyticsAlgorithmRead">;

export type PlayerAnalytics = Schema<"analytics.PlayerAnalytics">;

/** The organizer's manual shift override as saved by `POST /analytics/shift`. */
export type PlayerShiftUpdate = Schema<"analytics.PlayerShiftUpdate">;

export type TeamAnalytics = Schema<"analytics.TeamAnalytics">;

export type AnalyticsAnomaly = Schema<"analytics.AnalyticsAnomaly">;

export type TournamentAnalyticsSummary = Schema<"analytics.TournamentAnalyticsSummary">;

export type TournamentAnalytics = Schema<"analytics.TournamentAnalytics">;

// ────────────────────────────────────────────────────────────────────────────
// v2 ML — new analytics-service endpoints (Performance / Shift / Standings /
// Match Quality / Explainability).
// ────────────────────────────────────────────────────────────────────────────

export type PerformanceV2 = Narrow<
  Schema<"analytics.PerformanceRow">,
  { top_features: TopFeatureContribution[] | null }
>;

type TopFeatureContribution = { feature: string; shap: number; value: number | null };

export type StandingsDistribution = Narrow<
  Schema<"analytics.StandingsRow">,
  { position_histogram: Record<string, number> }
>;

type AnomalyKind = "underrated" | "troll" | "throw" | "sandbag";

type AnomalyFlag = {
  player_id: number;
  kind: AnomalyKind;
  score: number;
  reasons: string[];
  encounter_id?: number;
  verdict?: AnomalyVerdict | null;
};

export type MatchQuality = Narrow<Schema<"analytics.MatchQualityRow">, { anomaly_flags: AnomalyFlag[] | null }>;

export type PlayerAnomaly = Schema<"analytics.PlayerAnomalyRow">;

export type AnomalyVerdict = NonNullable<AnalyticsAnomaly["verdict"]>;

export type AnomalyFeedback = Narrow<Schema<"analytics.AnomalyFeedbackRow">, { verdict: AnomalyVerdict }>;

export type AnomalyFeedbackInput = Schema<"analytics.AnomalyFeedbackBody">;

export type Explanation = Narrow<
  Schema<"analytics.ExplanationRow">,
  { entity_kind: "player" | "team" | "encounter"; contributions: TopFeatureContribution[] }
>;

export type MLModelKind = "performance" | "shift" | "standings" | "match_quality";

export type MLArtifact = Schema<"analytics.MLArtifactRow">;

// ────────────────────────────────────────────────────────────────────────────
// Unified analytics job — single pipeline replacing Recalculate/Train/Infer.
// ────────────────────────────────────────────────────────────────────────────

export type AnalyticsJobKind = "compute" | "train_ml";
type AnalyticsJobStatus = "pending" | "running" | "succeeded" | "failed";

export interface AnalyticsJobProgressStage {
  state: "running" | "done" | "failed";
  detail?: Record<string, unknown>;
}

export type AnalyticsJob = Narrow<
  Schema<"analytics.AnalyticsJobRow">,
  {
    kind: AnalyticsJobKind;
    status: AnalyticsJobStatus;
    progress: Record<string, AnalyticsJobProgressStage>;
  }
>;

export type AnalyticsJobCreate = Schema<"analytics.AnalyticsJobCreate">;

/** Payload of `analytics_job.<status>` events emitted via realtime WS. */
export interface AnalyticsJobRealtimePayload {
  job_id: number;
  workspace_id: number;
  tournament_id: number;
  kind: AnalyticsJobKind;
  status: AnalyticsJobStatus;
  progress: Record<string, AnalyticsJobProgressStage>;
  error: string | null;
}
