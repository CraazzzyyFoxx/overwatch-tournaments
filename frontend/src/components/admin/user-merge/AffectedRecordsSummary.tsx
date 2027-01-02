"use client";

import { useMemo } from "react";
import { useTranslations } from "next-intl";

import type { UserMergePreviewResponse } from "@/types/admin.types";

// The backend reports affected-record counts under raw FK-path keys
// (e.g. "tournament.player.workspace_member_id"). Map them to human-readable
// labels for the admin preview: keys with one label are one line, unknown keys
// fall back to the raw key.
type AffectedRecordLabel =
  | "tournamentRosterEntries"
  | "balancerRegistrations"
  | "achievementResults"
  | "achievementOverrides"
  | "linkedAccount"
  | "rankHistory"
  | "streams"
  | "recaps"
  | "fanBookmarks"
  | "teamCaptaincies"
  | "uploadedLogs"
  | "matchReports"
  | "communityRanks"
  | "mixSeats"
  | "mixRatings"
  | "stageStandings"
  | "tournamentResults"
  | "draftSeats";
const AFFECTED_RECORD_LABELS: Record<string, AffectedRecordLabel> = {
  "tournament.player.workspace_member_id": "tournamentRosterEntries",
  "registration.registration.workspace_member_id": "balancerRegistrations",
  "achievements.evaluation_result.workspace_member_id": "achievementResults",
  "achievements.override.workspace_member_id": "achievementOverrides",
  "players.user.auth_user_id": "linkedAccount",
  "rank.rank_snapshot.user_id": "rankHistory",
  "stream.session.user_id": "streams",
  "stats.recap_share.player_id": "recaps",
  "stats.recap_profile.player_id": "recaps",
  "players.favorite_player.player_id": "fanBookmarks",
  "tournament.team.captain_id": "teamCaptaincies",
  "stats.ingest_job.uploader_user_id": "uploadedLogs",
  "encounter.readiness.ready_user_id": "matchReports",
  "encounter.result_audit.actor_user_id": "matchReports",
  "encounter.team_report.reporter_user_id": "matchReports",
  "encounter.game_claim.reporter_user_id": "matchReports",
  "balancer.member_rank.workspace_member_id": "communityRanks",
  "mix.player.workspace_member_id": "mixSeats",
  "balancer.member_hidden_rating.workspace_member_id": "mixRatings",
  "tournament.player_standing.workspace_member_id": "stageStandings",
  "tournament.player_standing_pin.workspace_member_id": "stageStandings",
  "tournament.participant_result.workspace_member_id": "tournamentResults",
  "tournament.flow_node_result.workspace_member_id": "tournamentResults",
  "draft.player.workspace_member_id": "draftSeats",
  "draft.team.captain_workspace_member_id": "draftSeats",
  "draft.pick.picked_by_workspace_member_id": "draftSeats"
};

const RANK_HISTORY_KEY = "rank.rank_snapshot.user_id";

export function AffectedRecordsSummary({
  preview,
  selectedAccountIds,
  targetName
}: Readonly<{
  preview: UserMergePreviewResponse;
  selectedAccountIds: number[];
  targetName: string;
}>) {
  const t = useTranslations("adminPeople.merge");
  // The rank history of an account left behind is deleted with the source.
  const discardedRanks = preview.source.social_accounts
    .filter((account) => !selectedAccountIds.includes(account.id))
    .reduce((total, account) => total + account.rank_snapshots, 0);
  const affectedEntries = useMemo(() => {
    const counts = new Map<string, number>();
    for (const [key, total] of Object.entries(preview.affected_counts)) {
      const count = key === RANK_HISTORY_KEY ? total - discardedRanks : total;
      const label = AFFECTED_RECORD_LABELS[key] ? t(AFFECTED_RECORD_LABELS[key]) : key;
      counts.set(label, (counts.get(label) ?? 0) + count);
    }
    return [...counts].filter(([, count]) => count > 0).sort((a, b) => b[1] - a[1]);
  }, [preview, discardedRanks, t]);

  return (
    <div className="space-y-3">
      <p className="text-sm font-medium" id="merge-affected-records">
        {t("moving", { name: targetName })}
      </p>
      <div aria-labelledby="merge-affected-records">
        {affectedEntries.length > 0 ? (
          <div className="space-y-1.5 text-sm">
            {affectedEntries.map(([label, count]) => (
              <div key={label} className="flex items-baseline justify-between gap-3">
                <span className="text-muted-foreground">{label}</span>
                <span className="tabular-nums">{count}</span>
              </div>
            ))}
          </div>
        ) : (
          <p className="text-sm text-muted-foreground">{t("nothing")}</p>
        )}
      </div>
      {discardedRanks > 0 ? (
        <p className="text-sm text-muted-foreground">{t("rankHistoryDiscarded", { count: discardedRanks })}</p>
      ) : null}
    </div>
  );
}
