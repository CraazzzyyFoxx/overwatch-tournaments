"use client";

import { useCallback, useMemo, useState, type ReactNode } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { inTime, ON_AIR } from "@/hooks/cast/reads";
import { useCastData, type CastNeed } from "@/hooks/cast/useCastData";
import { useBracketRoundLabel } from "@/hooks/useBracketRoundLabel";
import { useRealtimeTopic } from "@/hooks/useRealtimeTopic";
import { UNKNOWN_ROUND_SHAPE } from "@/lib/bracket/round-name";
import {
  pickPlayerMatch,
  STRIP_SIZE,
  stripName,
  stripScene,
  type PlayerMatch,
  type StripPicture
} from "@/lib/cast/player-strip";
import { shownCastGame } from "@/lib/cast/series";
import { BLANK_DOCUMENT } from "@/lib/cast/template";
import { useFormatter } from "@/lib/datetime/client";
import { encounterQueryKeys } from "@/lib/encounters/query-keys";
import { readAfresh } from "@/lib/realtime/read-afresh";
import encounterService from "@/services/encounter.service";
import type { CastAsset, CastMark } from "@/types/cast.types";
import type { Encounter } from "@/types/encounter.types";

import { CastSceneView } from "./CastSceneView";

const REFRESH_MS = 30_000;
const DAY = { day: "numeric", month: "short" } as const;
const NEEDS: readonly CastNeed[] = ["series"];
const NO_MARKS: CastMark[] = [];
const NO_ASSETS: CastAsset[] = [];

/** Every open series of the player, and the few they finished last. */
async function readSeries(playerId: number): Promise<Encounter[]> {
  const read = (status: string, count: number, sort: string, order: "asc" | "desc") =>
    encounterService.getAll(1, "", null, count, sort, order, "all", {
      player_id: playerId,
      status,
      entities: ["tournament", "teams", "teams.players"]
    });
  const pages = await Promise.all([
    read("live", -1, "scheduled_at", "asc"),
    read("upcoming", -1, "scheduled_at", "asc"),
    read("completed", 5, "played_at", "desc")
  ]);
  return pages.flatMap((page) => page.results);
}

/** `null` while nothing is read too. A failed read changes nothing: the match is chosen at the time of the last good one. */
function usePlayerMatch(playerId: number): PlayerMatch | null {
  const queryClient = useQueryClient();
  const queryKey = encounterQueryKeys.ofPlayer(playerId);
  const { data, dataUpdatedAt } = useQuery({
    ...ON_AIR,
    queryKey,
    queryFn: inTime(() => readSeries(playerId)),
    refetchInterval: REFRESH_MS,
    // OBS hides a source that is not in the scene: it must come back with the match of now.
    refetchIntervalInBackground: true
  });
  const match = useMemo(
    () => (data ? pickPlayerMatch(data, playerId, dataUpdatedAt) : null),
    [data, playerId, dataUpdatedAt]
  );
  useRealtimeTopic<{ resources?: string[] }>(
    match && `tournament:${match.encounter.tournament_id}:invalidation`,
    ({ data: { resources = [] } }) => {
      if (resources.includes("tournament.encounters") || resources.includes("tournament.structure")) {
        void readAfresh(queryClient, queryKey);
      }
    }
  );
  return match;
}

/** A player's own match, whatever tournament it is in; `idle` while there is none. */
export function PlayerStrip({ playerId, idle = null }: Readonly<{ playerId: number; idle?: ReactNode }>) {
  const match = usePlayerMatch(playerId);
  return match ? <MatchStrip match={match} idle={idle} /> : idle;
}

function MatchStrip({ match, idle }: Readonly<{ match: PlayerMatch; idle: ReactNode }>) {
  const t = useTranslations("cast.strip");
  const tBracket = useTranslations("bracket");
  const tCommon = useTranslations("common");
  const format = useFormatter();
  const roundLabel = useBracketRoundLabel();
  const { data } = useCastData(
    {
      workspaceId: match.encounter.workspace_id,
      tournamentId: match.encounter.tournament_id,
      encounterId: match.encounter.id,
      nextEncounterId: null,
      swapped: match.own.slot === 2,
      marks: NO_MARKS,
      pauseUntil: null
    },
    NEEDS
  );
  const detailsOf = ({ encounter }: PlayerMatch) => (data?.match?.encounterId === encounter.id ? data.match : null);

  // The old match stays until the new one can be drawn. One without an opponent has no more to wait for.
  const [held, setHeld] = useState<PlayerMatch | null>(null);
  const shown = match.rival === null || detailsOf(match) ? match : held;
  if (shown !== held) setHeld(shown);
  if (!shown) return idle;

  const { phase, encounter, own, rival } = shown;
  const details = detailsOf(shown);
  const round = encounter.is_third_place
    ? tBracket("thirdPlace")
    : encounter.round
      ? (details?.round ?? roundLabel(encounter.round, UNKNOWN_ROUND_SHAPE))
      : null;
  const game = phase === "live" && details ? shownCastGame(details.games) : null;
  const map = game?.mapName ? t("map", { number: game.position, name: game.mapName }) : null;
  const words = { own: stripName(own), rival: rival ? stripName(rival) : tCommon("tbd") };
  const caption = [encounter.tournament?.name, round, map].filter(Boolean).join(" · ");

  if (phase === "next") {
    const start = encounter.scheduled_at && new Date(encounter.scheduled_at);
    const isToday = start && format.dateTime(start, DAY) === format.dateTime(new Date(), DAY);
    return (
      <StripView
        picture={{
          ...words,
          label: start ? t("next") : null,
          value: start
            ? format.dateTime(start, {
                ...(isToday ? null : DAY),
                hour: "2-digit",
                minute: "2-digit"
              })
            : t("next"),
          caption
        }}
      />
    );
  }
  // The final score is the standing itself, which the list already has.
  const score = phase === "live" && details ? details.score : { a: own.score, b: rival?.score ?? 0 };
  return (
    <StripView
      picture={{
        ...words,
        label: phase === "finished" ? t("result") : null,
        value: `${score.a} : ${score.b}`,
        caption
      }}
    />
  );
}

/** The strip, as wide as its parent. */
export function StripView({ picture }: Readonly<{ picture: StripPicture }>) {
  const [width, setWidth] = useState(0);
  const measure = useCallback((element: HTMLDivElement | null) => {
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => setWidth(entry.contentRect.width));
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  const scale = width / STRIP_SIZE.w;
  return (
    <div ref={measure} style={{ height: STRIP_SIZE.h * scale, overflow: "hidden" }}>
      <div style={{ width: STRIP_SIZE.w, transform: `scale(${scale})`, transformOrigin: "0 0" }}>
        <CastSceneView
          scene={stripScene(picture)}
          size={STRIP_SIZE}
          document={BLANK_DOCUMENT}
          assets={NO_ASSETS}
          data={null}
        />
      </div>
    </div>
  );
}
