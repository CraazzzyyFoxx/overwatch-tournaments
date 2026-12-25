"use client";

import { useLayoutEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import type { ReceivedCastState } from "@/hooks/cast/useCastState";
import { isNotFoundError } from "@/lib/api/error";
import { catalogListQueryOptions } from "@/lib/catalog/query-options";
import { tournamentQueryKeys } from "@/lib/tournament/query-keys";
import tournamentService from "@/services/tournament.service";

/** The plate as a scene draws it. */
export interface CastPlate {
  id: number;
  title: string;
  detail: string | null;
  /** Whose colour it wears; `null` is the event's. */
  teamId: number | null;
  heroUrl: string | null;
  /** Milliseconds, already in this computer's clock. */
  until: number;
}

const ON_AIR = {
  retry: (_: number, error: unknown) => !isNotFoundError(error),
  meta: { suppressErrorToast: true }
};

/** The plate over the scenes, until its time is out. */
export function useCastBanner(state: ReceivedCastState | null): CastPlate | null {
  const t = useTranslations("cast.render.plate");
  const tournamentId = state?.tournament_id ?? null;
  // Read before there is a plate, so that its portrait comes with it. A match has its tournament's discipline, and
  // the tournament stays when the match under the plate is over.
  const { data: tournament } = useQuery({
    ...ON_AIR,
    queryKey: tournamentQueryKeys.detail(tournamentId ?? 0),
    queryFn: () => tournamentService.getPublicOverview(tournamentId!),
    enabled: tournamentId !== null,
    staleTime: Infinity
  });
  const discipline = tournament?.discipline ?? "";
  const { data: heroes } = useQuery({
    ...catalogListQueryOptions(discipline, "character"),
    ...ON_AIR,
    enabled: discipline !== ""
  });

  const banner = state?.banner ?? null;
  const id = banner?.id ?? null;
  const until = state && banner ? Date.parse(banner.until) + state.receivedAt - Date.parse(state.server_time) : 0;
  /** The plate whose time ran out here: nothing new comes from the server then. */
  const [gone, setGone] = useState<number | null>(null);
  // Before the paint: a page opened long after a plate still finds it in the state.
  useLayoutEffect(() => {
    if (id === null) return;
    const look = () => {
      if (Date.now() >= until) setGone(id);
    };
    look();
    // The timer of a hidden page is up to a minute late, so being shown counts too.
    const timer = setTimeout(() => setGone(id), until - Date.now());
    document.addEventListener("visibilitychange", look);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", look);
    };
  }, [id, until]);

  const shown = id === gone ? null : banner;
  const heroUrl = heroes?.results.find((hero) => hero.id === shown?.character_id)?.image_path ?? null;
  return useMemo(
    () =>
      shown && {
        id: shown.id,
        title: shown.title,
        detail:
          shown.kills !== null && shown.seconds !== null
            ? // A tenth at least: "in 0 seconds" says nothing.
              t("kills", { count: shown.kills, seconds: Math.max(0.1, Math.round(shown.seconds * 10) / 10) })
            : shown.detail,
        teamId: shown.team_id,
        heroUrl,
        until
      },
    [shown, heroUrl, until, t]
  );
}
