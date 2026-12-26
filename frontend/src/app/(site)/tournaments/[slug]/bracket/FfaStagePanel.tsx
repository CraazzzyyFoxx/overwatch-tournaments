"use client";

import Link from "next/link";
import { ChevronRight } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import FfaLobbyTable, { lobbyGamePositions } from "@/components/ffa/FfaLobbyTable";
import { LinkTabs } from "@/components/kit/LinkTabs";
import { Badge } from "@/components/ui/badge";
import { useErrorShown } from "@craazzzyyfoxx/admin-kit/kit/request-failures";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card } from "@craazzzyyfoxx/admin-kit/ui/card";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import { standingsCuts } from "@/lib/flow/standingsCuts";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import { cn } from "@/lib/utils";
import ffaService from "@/services/ffa.service";
import type { FlowRead } from "@/types/flow.types";
import type { Stage } from "@/types/tournament.types";

import { isStagePreview } from "./bracketData";
import type { BracketTabs } from "./bracketStages.model";

/**
 * An `ffa_league` stage on the public bracket.
 *
 * It replaces `GroupStagePanel` rather than extending it: an FFA stage has no
 * pairings, so there is no bracket to draw and no matches/standings switch to
 * offer — the lobby table IS both. One request answers every lobby of the
 * stage (`GET /tournaments/{id}/stages/{stage_id}/ffa`), so a stage with four
 * groups costs one round trip instead of four.
 */
export function FfaStagePanel({
  tournamentId,
  stage,
  flow,
  bracketTabs
}: Readonly<{
  tournamentId: number;
  stage: Stage;
  /** The tournament's flow: the filters after this stage draw each lobby's cut lines. */
  flow?: FlowRead;
  bracketTabs?: BracketTabs;
}>) {
  const t = useTranslations();
  const lobbiesQuery = useQuery({
    queryKey: tournamentQueryKeys.ffaStage(tournamentId, stage.id),
    queryFn: () => ffaService.getStage(tournamentId, stage.id)
  });
  useErrorShown(lobbiesQuery.error);
  const isPreview = isStagePreview(stage);
  const lobbies = lobbiesQuery.data ?? [];

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-col gap-3 border-b border-[color:var(--aqt-border)] bg-[color:var(--aqt-overlay-1)] px-4 py-4">
        {bracketTabs && bracketTabs.items.length > 1 ? (
          <div className="flex min-w-0 flex-col items-start gap-2">
            <div className="flex flex-wrap items-center gap-3">
              <LinkTabs
                variant="pill"
                items={bracketTabs.items}
                activeKey={bracketTabs.activeKey}
                ariaLabel={t("tournamentDetail.stageTabsLabel")}
              />
              {isPreview && <Badge variant="outline">{t("common.bracketPreview")}</Badge>}
            </div>
            <Eyebrow as="p" tone="dim">
              {t("ffa.stageLobbies")}
            </Eyebrow>
          </div>
        ) : (
          <div className="min-w-0">
            <h3 className="truncate text-lg font-semibold text-[color:var(--aqt-fg)]">
              {stage.name}
              {isPreview && (
                <Badge variant="outline" className="ml-2 align-middle">
                  {t("common.bracketPreview")}
                </Badge>
              )}
            </h3>
            <Eyebrow as="p" tone="dim" className="mt-1">
              {t("ffa.stageLobbies")}
            </Eyebrow>
          </div>
        )}
      </div>

      <div className="space-y-6 p-4">
        {lobbiesQuery.isPending ? (
          <Skeleton className="h-64 w-full rounded-xl" />
        ) : lobbiesQuery.isError ? (
          <div className="space-y-3 py-8 text-center text-[color:var(--aqt-fg-muted)]">
            <p>{t("ffa.stageFailed")}</p>
            <Button variant="outline" onClick={() => void lobbiesQuery.refetch()}>
              {t("ffa.retry")}
            </Button>
          </div>
        ) : lobbies.length === 0 ? (
          <div className="py-8 text-center text-[color:var(--aqt-fg-muted)]">
            {t("ffa.stageEmpty")}
          </div>
        ) : (
          lobbies.map((lobby) => {
            const confirmed = new Set(
              lobby.rows.flatMap((row) =>
                row.games.filter((game) => game.state === "confirmed").map((game) => game.position)
              )
            );
            const positions = lobbyGamePositions(lobby);
            return (
              <section key={lobby.encounter_id} className="min-w-0 space-y-1">
                <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-2">
                  <h4 className="text-base font-semibold">
                    {isPreview ? (
                      <span className="text-[color:var(--aqt-fg)]">{lobby.name}</span>
                    ) : (
                      <Link
                        href={`/encounters/${lobby.encounter_id}`}
                        className="inline-flex items-center gap-1 text-[color:var(--aqt-fg)] underline-offset-4 hover:text-[color:var(--aqt-teal)] hover:underline"
                      >
                        {lobby.name}
                        <ChevronRight aria-hidden className="size-4" />
                      </Link>
                    )}
                  </h4>
                  {/* One segment per game of the series, lit where that game is
                      confirmed: a played game 3 with game 2 still open shows as such. */}
                  <div
                    role="img"
                    aria-label={t("ffa.gamesProgress", { played: confirmed.size, total: positions.length })}
                    className="flex items-center gap-2"
                  >
                    <span aria-hidden className="flex gap-1">
                      {positions.map((position) => (
                        <span
                          key={position}
                          className={cn(
                            "h-1.5 w-5 rounded-full",
                            confirmed.has(position)
                              ? "bg-[color:var(--aqt-teal)]"
                              : "bg-[color:var(--aqt-overlay-3)] ring-1 ring-inset ring-[color:var(--aqt-border)]"
                          )}
                        />
                      ))}
                    </span>
                    <span aria-hidden className="aqt-tnum text-caption text-[color:var(--aqt-fg-dim)]">
                      {confirmed.size}/{positions.length}
                    </span>
                  </div>
                </div>
                {lobby.rows.length === 0 ? (
                  <p className="py-4 text-center text-[color:var(--aqt-fg-muted)]">
                    {t("ffa.lobbyEmpty")}
                  </p>
                ) : (
                  <FfaLobbyTable lobby={lobby} cuts={standingsCuts(flow, stage, lobby.stage_item_id)} />
                )}
              </section>
            );
          })
        )}
      </div>
    </Card>
  );
}
