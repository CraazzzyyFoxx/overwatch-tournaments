"use client";

import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { useErrorShown } from "@craazzzyyfoxx/admin-kit/kit/request-failures";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { DisciplineWidget } from "@/disciplines/DisciplineWidget";
import { loadMatchUI } from "@/disciplines/registry/match";
import { useDisciplineMetadata } from "@/hooks/useDisciplineMetadata";
import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import encounterService from "@/services/encounter.service";

/** The heroes an opponent played on the previous map, in portraits: what a ban against them is weighed on. */
export function PickBanPlayerHeroes({
  playerId,
  matchId
}: Readonly<{ playerId: number; matchId: number | null }>) {
  const t = useTranslations("pickBan.room.playerHeroes");
  const history = useQuery({
    queryKey: encounterQueryKeys.matchDetail(matchId),
    queryFn: () => encounterService.getMatch(matchId!),
    enabled: matchId != null
  });
  const match = history.data;
  const metadata = useDisciplineMetadata(match?.workspace_id ?? "all", match?.discipline ?? null);
  useErrorShown([history.error, metadata.error]);
  // The target id is a tournament registration, not an observed member: it names the global player through the
  // roster of the source team its participation drew from.
  const userId =
    match?.encounter?.teams
      ?.flatMap((seat) => seat.team?.players ?? [])
      .find((candidate) => candidate.id === playerId)?.user_id ?? null;

  // Nothing to look back at (the first map, no parsed log) is not worth a line per player.
  if (matchId == null) return null;
  if (history.isPending || (match && metadata.isPending)) {
    return (
      <div role="status" className="flex gap-1">
        <span className="sr-only">{t("loading")}</span>
        {[0, 1, 2].map((hero) => (
          <Skeleton key={hero} aria-hidden className="size-6 rounded-full" />
        ))}
      </div>
    );
  }
  if (history.isError || metadata.isError) {
    const read = history.isError ? history : metadata;
    return (
      <Button
        type="button"
        variant="outline"
        size="xs"
        title={t("error")}
        className="pointer-events-auto"
        disabled={read.isFetching}
        onClick={() => void read.refetch()}
      >
        {t("retry")}
      </Button>
    );
  }
  if (!match || !metadata.data) return null;
  return (
    <DisciplineWidget
      discipline={match.discipline}
      load={loadMatchUI}
      slot="matchCharacters"
      capabilities={metadata.data.discipline.capabilities}
      props={{ match, userId, metadata: metadata.data }}
      fallback={null}
    />
  );
}
