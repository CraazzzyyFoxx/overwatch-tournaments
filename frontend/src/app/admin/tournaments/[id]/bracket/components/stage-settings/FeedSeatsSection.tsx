"use client";

import { useId } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { AlertTriangle } from "lucide-react";
import { LoadErrorNote } from "@craazzzyyfoxx/admin-kit/kit/EmptyNote";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";

import { SettingGroup } from "@/components/kit/SettingRow";
import { adminQueryKeys } from "@/lib/admin/query-keys";
import adminService from "@/services/admin.service";
import type { StageFeedSeats } from "@/types/admin.types";
import type { Stage } from "@/types/tournament.types";

/**
 * Who the earlier stage sends into this bracket by its table as it stands, seed by seed, and whether their number fits
 * the bracket. The server plans both with the code that seats the teams; the SAVED rule is what it reads.
 */
export function FeedSeatsSection({ stage }: Readonly<{ stage: Stage }>) {
  const t = useTranslations("adminBracket.feedSeats");
  const tItems = useTranslations("adminBracket.labels.itemTypes");
  const ids = useId();
  const query = useQuery({
    queryKey: adminQueryKeys.stageFeedSeats(stage.tournament_id, stage.id),
    queryFn: () => adminService.getStageFeedSeats(stage.id)
  });
  const { data } = query;
  // A filter fed by several stages, whose wiring the rule above tells in words, or a bracket already being played.
  if (data?.status === null) return null;

  const list = (seats: StageFeedSeats["seats"], start: number, labelledBy?: string) => (
    <ol start={start} aria-labelledby={labelledBy} className="list-decimal gap-x-6 text-caption tabular-nums @md:columns-2">
      {seats.map(({ team_id, name }, index) => (
        <li key={start + index} className="ml-7 break-inside-avoid py-0.5 pl-1">
          {team_id == null ? (
            <span className="text-muted-foreground">{t("free")}</span>
          ) : (
            <span className="wrap-anywhere">{name}</span>
          )}
        </li>
      ))}
    </ol>
  );

  let body;
  if (!data) {
    body = query.isError ? (
      <LoadErrorNote title={t("loadError")} error={query.error} onRetry={() => void query.refetch()} />
    ) : (
      <Skeleton className="h-32 w-full" />
    );
  } else {
    const { count, places, seats } = data;
    const upper = seats.filter((seat) => !seat.lower);
    const lower = seats.filter((seat) => seat.lower);
    body = (
      <>
        {query.isError ? (
          <div className="pb-3">
            <LoadErrorNote title={t("refreshError")} error={query.error} onRetry={() => void query.refetch()} />
          </div>
        ) : null}
        <div role="status" className="py-3 text-caption first:pt-0 last:pb-0 empty:hidden">
          {query.isError ? null : count != null && places != null && count !== places ? (
            <p className="flex items-start gap-1.5 text-warning">
              <AlertTriangle aria-hidden className="mt-0.5 size-3.5 shrink-0" />
              <span className="min-w-0">{t("mismatch", { count, places })}</span>
            </p>
          ) : (
            <p>{count == null ? t("countUnknown") : t("count", { count })}</p>
          )}
        </div>
        {lower.length > 0 ? (
          <div className="space-y-3 pt-3">
            <div>
              <h3 id={`${ids}-upper`} className="mb-1 text-caption font-semibold">{tItems("bracket_upper")}</h3>
              {list(upper, 1, `${ids}-upper`)}
            </div>
            <div>
              <h3 id={`${ids}-lower`} className="mb-1 text-caption font-semibold">{tItems("bracket_lower")}</h3>
              {list(lower, upper.length + 1, `${ids}-lower`)}
            </div>
          </div>
        ) : seats.length > 0 ? (
          <div className="pt-3">{list(upper, 1)}</div>
        ) : null}
      </>
    );
  }

  return (
    <SettingGroup id="stage-feed-seats" title={t("title")} description={data?.status && !query.isError ? t(`status.${data.status}`) : undefined}>
      {body}
    </SettingGroup>
  );
}
