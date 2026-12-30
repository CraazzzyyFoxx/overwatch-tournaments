"""Human-readable docs (summary + description) for analytics-service RPC
subjects, merged into the gateway's OpenAPI by the export script. Prose only.
"""

from __future__ import annotations

DOCS: dict[str, dict] = {
    "rpc.analytics.list_algorithms": {
        "summary": "List algorithms",
        "description": "Permission: public; no authentication required. Returns a paginated list of analytics algorithms, optionally filtered by tournament_id.",
    },
    "rpc.analytics.get_algorithm": {
        "summary": "Get algorithm",
        "description": "Permission: public; no authentication required. Returns a single analytics algorithm by id.",
    },
    "rpc.analytics.get_analytics": {
        "summary": "Tournament analytics",
        "description": "Permission: public; authentication optional. Returns per-team analytics (players, wins/losses, shifts) for a tournament and required algorithm; 404 if the algorithm is missing, or the tournament is hidden from the caller. `anomalies` are filled only for a caller with `analytics.update` in the tournament's workspace, and empty for everyone else; until a series of the tournament is finished `predicted_place` and `placement_delta` are null for everyone else too.",
    },
    "rpc.analytics.get_streaks": {
        "summary": "Player streaks",
        "description": "Permission: public; authentication optional. Returns players' placement streaks across recent tournaments for the given tournament_id; 404 if the tournament is hidden from the caller.",
    },
    "rpc.analytics.performance": {
        "summary": "Performance rows",
        "description": "Permission: global `analytics.read`. Returns ML performance rows for a tournament, optionally filtered by algorithm_id.",
    },
    "rpc.analytics.standings": {
        "summary": "Standings distribution",
        "description": "Permission: global `analytics.read`. Returns standings-distribution rows for a tournament, optionally filtered by algorithm_id. Empty until a series of the tournament is finished, unless the caller also holds `analytics.update` in the tournament's workspace.",
    },
    "rpc.analytics.match_quality": {
        "summary": "Match quality",
        "description": "Permission: global `analytics.read`. Returns per-encounter match-quality rows for a tournament, optionally filtered by algorithm_id. `anomaly_flags` are null unless the caller also holds global `analytics.update`.",
    },
    "rpc.analytics.player_anomalies": {
        "summary": "Player anomalies",
        "description": "Permission: global `analytics.update`. Returns player-anomaly rows for a tournament, optionally filtered by player_id and kind. For `kind=underrated` (the chance that the rank is set too low) `score` is the estimate before the organizer's answer.",
    },
    "rpc.analytics.feedback_list": {
        "summary": "List anomaly feedback",
        "description": "Permission: global `analytics.update`. Returns all anomaly-feedback rows recorded for a tournament.",
    },
    "rpc.analytics.explain": {
        "summary": "Explain player",
        "description": "Permission: global `analytics.read`. Returns the most recent explanation row for a player in a tournament (optionally by algorithm_id); 404 if none found.",
    },
    "rpc.analytics.artifacts": {
        "summary": "ML artifacts",
        "description": "Permission: global `analytics.read`. Returns ML model artifacts ordered by creation, optionally filtered by model_kind and active_only.",
    },
    "rpc.analytics.jobs_active": {
        "summary": "Active job",
        "description": "Permission: global `analytics.read`. Returns the currently active analytics job for the optional workspace_id, or null if none.",
    },
    "rpc.analytics.jobs_list": {
        "summary": "List jobs",
        "description": "Permission: global `analytics.read`. Returns recent analytics jobs (default limit 20), optionally scoped by workspace_id and active_only.",
    },
    "rpc.analytics.jobs_get": {
        "summary": "Get job",
        "description": "Permission: global `analytics.read`. Returns a single analytics job by id; 404 if not found.",
    },
    "rpc.analytics.shift": {
        "summary": "Override player shift",
        "description": "Permission: global `analytics.update`. Sets the organizer's manual shift override (`AnalyticsPlayer.shift`) for a player and returns the saved value; 404 if the player has no analytics row.",
    },
    "rpc.analytics.feedback_submit": {
        "summary": "Submit anomaly feedback",
        "description": 'Permission: `analytics.update` in the tournament\'s workspace. Upserts a reviewer verdict/note for a player anomaly and returns the saved row; 404 if the tournament is hidden from the caller or has no such anomaly for this player. For `kind=underrated`, `confirmed` answers "raise the rank" and `dismissed` "the rank is right": the answer moves the estimate shown by later reads and never changes a rank.',
    },
    "rpc.analytics.create_job": {
        "summary": "Create analytics job",
        "description": "Permission: superuser for `kind=train_ml`; for `kind=compute`, workspace `analytics.update` when `workspace_id` is supplied (that workspace must also be verified or trusted) or global `analytics.update` when it is omitted. Creates an analytics job and enqueues it to the worker, returning 202; 409 on an active-job conflict.",
    },
    "rpc.analytics.recalculate": {
        "summary": "Recalculate analytics",
        "description": "Permission: workspace `analytics.update` when `workspace_id` is supplied (that workspace must also be verified or trusted), else global `analytics.update`. Creates a 202 async compute job for a tournament (optionally scoped to given algorithm_ids). Metered as `analytics.recalculate`: the call consumes quota against the caller's workspace/API-key limits and answers 429 `quota_exceeded` with a `Retry-After` header once they are spent.",
    },
    "rpc.analytics.points": {
        "summary": "Recompute points",
        "description": "Permission: workspace `analytics.update` when `workspace_id` is supplied (that workspace must also be verified or trusted), else global `analytics.update`. Creates a 202 async compute job scoped to the Points algorithm for the required tournament_id.",
    },
}
