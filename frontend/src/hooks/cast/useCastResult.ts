"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { loadCastMap } from "@/disciplines/registry/cast";
import { inTime, MINUTE, ON_AIR } from "@/hooks/cast/reads";
import type { CastData } from "@/hooks/cast/useCastData";
import { castEnding, resultPlayers, type CastResult } from "@/lib/cast/result";
import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import encounterService from "@/services/encounter.service";
import type { Encounter } from "@/types/encounter.types";

const NO_PLAYERS = { mvp: null, stats: null };

/**
 * The result of the last map of the match on air, or of its series. Whether
 * that series was the tournament's last is for `useCastData`, which reads the
 * bracket.
 *
 * `settled` once the picture may be drawn: the players of a map come with its
 * log, minutes later or never, and nothing waits for them.
 */
export function useCastResult({
  enabled,
  encounter,
  match
}: {
  /** A scene on this page shows results. */
  enabled: boolean;
  encounter: Encounter | undefined;
  match: CastData["match"];
}): { result: CastResult | null; settled: boolean } {
  const t = useTranslations("cast.render");
  const ending = useMemo(
    () => (enabled && encounter && match ? castEnding(encounter, match) : null),
    [enabled, encounter, match]
  );
  const logId = ending?.log?.id ?? null;
  const discipline = encounter?.discipline ?? "";
  // One entry per log: the players of another map are never at hand under this one.
  const players = useQuery({
    ...ON_AIR,
    queryKey: [...encounterQueryKeys.matchDetail(logId), "cast"],
    queryFn: inTime(async () => {
      const read = await loadCastMap(discipline);
      return read && read(await encounterService.getMatch(logId!));
    }),
    enabled: logId !== null,
    staleTime: 5 * MINUTE,
    // The same log read again by the site (a corrected parser, an organizer's request) raises no event.
    refetchInterval: 5 * MINUTE
  }).data;

  const result = useMemo((): CastResult | null => {
    if (!ending || !match) return null;
    const { kind, game, winner, score } = ending;
    return { kind, game, winner, score, ...(players ? resultPlayers(players, match.teams, t) : NO_PLAYERS) };
  }, [ending, match, players, t]);
  return { result, settled: true };
}
