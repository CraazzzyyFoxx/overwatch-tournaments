"use client";

import { useQuery } from "@tanstack/react-query";
import { ImageOff } from "lucide-react";
import { useTranslations } from "next-intl";

import { TournamentTeamCardFrame } from "@/components/TournamentTeamCard";
import { Eyebrow } from "@craazzzyyfoxx/admin-kit/ui/eyebrow";
import { FilterChip } from "@craazzzyyfoxx/admin-kit/ui/filter-chip";
import Image from "@/components/ui/image";
import { useQueryParams } from "@/hooks/useQueryParams";
import { isEncounterCompleted } from "@/lib/encounter/status";
import { tournamentEncountersQueryOptions } from "@/lib/tournament/encounters-query";
import { cn } from "@/lib/utils";
import type { CatalogEntityRead } from "@/types/catalog.types";
import type { Tournament } from "@/types/tournament.types";

import { MapCard } from "../_components/MapCard";
import { SectionToolbar } from "../_components/SectionToolbar";
import { TournamentPageState } from "../_components/TournamentPageState";
import { TournamentMapsSkeleton } from "../_components/TournamentSkeletons";
import {
  useTournamentMapPool,
  type MapPoolRest,
  type MapPoolScopeView
} from "../_hooks/useTournamentMapPool";
import { CardColumns } from "./_components/OverviewCards";
import { balanceColumns } from "./tournamentInsights.model";

/** What was played from which pool: `<pool key>:<map position, 0 = any>` → map id → times. */
type PlayedIndex = Map<string, Map<number, number>>;

/**
 * The map pool. Each stage's rounds in two even columns; every slot names its mode and shows its candidates as short
 * strips, three abreast at any width. Once maps are played, each strip carries how often it came up in that slot and
 * the ones that never did step back.
 */
export default function TournamentMapsPage({ tournament }: Readonly<{ tournament: Tournament }>) {
  const t = useTranslations();
  const { searchParams, setParams } = useQueryParams();
  const mapPool = useTournamentMapPool(tournament.id, tournament.discipline);
  const encountersQuery = useQuery(tournamentEncountersQueryOptions(tournament));

  if (mapPool.isError && mapPool.pool.total === 0) {
    return <TournamentPageState state="initial-error" error={mapPool.error} onRetry={() => mapPool.refetch()} />;
  }
  if (mapPool.isPending) return <TournamentMapsSkeleton />;

  // Each played map counts for the pool its match played from: its own round's, else the stage's. At its own position
  // and at "any" (a pool-mode round). The third-place match shares the final's round, never its pool.
  const ownPools = new Set(
    mapPool.stages.flatMap((stage) => stage.rounds.map((round) => round.key))
  );
  const played: PlayedIndex = new Map();
  for (const encounter of (encountersQuery.data?.results ?? []).filter(isEncounterCompleted)) {
    const own = `${encounter.is_third_place ? "third" : "round"}:${encounter.stage_id}:${encounter.round}`;
    const scope = ownPools.has(own) ? own : `stage:${encounter.stage_id}`;
    for (const match of encounter.matches ?? []) {
      for (const position of match.map_index ? [0, match.map_index] : [0]) {
        const key = `${scope}:${position}`;
        const counts = played.get(key) ?? new Map<number, number>();
        counts.set(match.map_id, (counts.get(match.map_id) ?? 0) + 1);
        played.set(key, counts);
      }
    }
  }

  const stageParam = searchParams?.get("stage") ?? null;
  const selected = mapPool.stages.find((stage) => String(stage.stageId) === stageParam) ?? null;
  const pool = selected?.pool ?? mapPool.pool;
  const stages = selected ? [selected] : mapPool.stages;

  if (pool.total === 0) {
    return (
      <TournamentPageState
        state="empty"
        title={t("tournamentDetail.maps.emptyTitle")}
        description={t("tournamentDetail.maps.emptyDescription")}
      />
    );
  }

  return (
    <section
      className="grid w-full min-w-0 max-w-full gap-4 *:min-w-0"
      aria-label={t("common.maps")}
    >
      {mapPool.stages.length > 1 ? (
        <SectionToolbar variant="plain" label={t("tournamentDetail.mapPool.stagesLabel")}>
          <FilterChip active={selected === null} onClick={() => setParams({ stage: null })}>
            {t("tournamentDetail.mapPool.allStages")}
          </FilterChip>
          {mapPool.stages.map((stage) => (
            <FilterChip
              key={stage.stageId}
              active={selected?.stageId === stage.stageId}
              // The same pool on every stage has no size worth telling apart.
              count={
                mapPool.stages.every((item) => item.pool.total === stage.pool.total)
                  ? undefined
                  : stage.pool.total
              }
              onClick={() => setParams({ stage: String(stage.stageId) })}
            >
              {stage.stageName}
            </FilterChip>
          ))}
        </SectionToolbar>
      ) : null}

      {stages.length === 0 ? (
        // One tournament-wide config: the merged pool IS the rule, by mode.
        <div className="grid gap-5">
          {pool.byGamemode.map((group) => (
            <div key={group.gamemode}>
              <Eyebrow as="h3" className="mb-2 flex items-center gap-1.5">
                <ModeIcon mode={group.maps[0]?.parent ?? null} />
                {group.gamemode}
              </Eyebrow>
              <div
                className="grid gap-2"
                style={{ gridTemplateColumns: "repeat(auto-fill, minmax(11rem, 1fr))" }}
              >
                {group.maps.map((map) => (
                  <MapCard key={map.id} map={map} />
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        stages.map((stage) => {
          // A round's height is its slots: split so both columns hold about as many. A round that takes any map of the
          // pool is one long strip of them and has the row to itself.
          const open = stage.rounds.some((round) => round.slots === null);
          const { left, right, tail } = open
            ? { left: [], right: [], tail: null }
            : balanceColumns(stage.rounds, (round) => (round.slots?.length ?? 1) + 0.6);
          const nameOf = (round: MapPoolScopeView) =>
            round.round ??
            t(
              stage.rounds.length > 1
                ? "tournamentDetail.mapPool.rounds.restOfStage"
                : "tournamentDetail.mapPool.rounds.wholeStage"
            );
          const card = (round: MapPoolScopeView) => (
            <RoundCard key={round.key} round={round} name={nameOf(round)} played={played} />
          );
          return (
            <section key={stage.stageId} aria-label={stage.stageName} className="grid gap-3">
              <h3 className="text-ui font-semibold text-[color:var(--aqt-fg)]">
                {stage.stageName}
              </h3>
              {left.length === 0 || right.length === 0 ? (
                <div className="grid gap-3">{stage.rounds.map(card)}</div>
              ) : (
                <>
                  <CardColumns even main={left.map(card)} side={right.map(card)} />
                  {tail ? (
                    <RoundCard round={tail} name={nameOf(tail)} played={played} wide />
                  ) : null}
                </>
              )}
            </section>
          );
        })
      )}
      {mapPool.rest && selected === null ? (
        <RoundCard
          round={mapPool.rest}
          name={t("tournamentDetail.mapPool.rounds.rest")}
          wide
        />
      ) : null}
    </section>
  );
}

/** The one mode every map here plays, or `null` when they disagree. */
function singleMode(maps: readonly CatalogEntityRead[]): CatalogEntityRead | null {
  const first = maps[0]?.parent ?? null;
  return first && maps.every((map) => map.parent?.id === first.id) ? first : null;
}

function ModeIcon({ mode }: Readonly<{ mode: CatalogEntityRead | null }>) {
  if (!mode?.image_path) return null;
  return (
    <Image src={mode.image_path} alt="" width={13} height={13} aria-hidden className="shrink-0" />
  );
}

/**
 * A round: one row per map of the series, its mode named beside the number, the candidates three abreast. Without
 * `played` (the pool of the other rounds, spread over the tournament) it says nothing about counts.
 */
function RoundCard({
  round,
  name,
  played,
  wide = false
}: Readonly<{ round: MapPoolRest; name: string; played?: PlayedIndex; wide?: boolean }>) {
  const t = useTranslations();
  const tp = useTranslations("tournamentDetail");
  const slots = round.slots ?? [
    { position: 0, maps: round.pool.byGamemode.flatMap((group) => group.maps) }
  ];

  return (
    <TournamentTeamCardFrame
      data-map-pool-round={round.key}
      name={name}
      metricValue={round.slots ? `Bo${round.slots.length}` : undefined}
    >
      {/* Full width (the round left over under the columns), the series' maps sit side by side. */}
      <div
        className={cn(
          "divide-y divide-[color:var(--aqt-overlay-border)]",
          wide && slots.length > 1 && "lg:grid lg:grid-cols-2 lg:divide-y-0"
        )}
      >
        {slots.map((slot) => {
          const mode = singleMode(slot.maps);
          const counts = played?.get(`${round.key}:${slot.position}`);
          const times = (map: CatalogEntityRead) => (counts ? (counts.get(map.id) ?? 0) : null);
          // Once maps are played, the order is the news: the most played first, the ones nobody took last.
          const maps = counts
            ? [...slot.maps].sort((a, b) => (times(b) ?? 0) - (times(a) ?? 0))
            : slot.maps;
          // Any map in any slot: nothing to name on the left.
          const anyMap = slot.position === 0 && mode === null;
          return (
            <div
              key={slot.position}
              className={cn(
                "grid gap-2 px-3.5 py-3",
                !anyMap && "sm:grid-cols-[6rem_minmax(0,1fr)] sm:items-center sm:gap-3"
              )}
            >
              {anyMap ? null : (
                <div className="flex items-baseline gap-2 sm:grid sm:gap-0.5">
                  {slot.position > 0 ? (
                    <Eyebrow as="div">
                      {t("tournamentDetail.mapPool.slot", { n: slot.position })}
                    </Eyebrow>
                  ) : null}
                  <span className="flex min-w-0 items-center gap-1.5 text-label text-[color:var(--aqt-fg-muted)]">
                    <ModeIcon mode={mode} />
                    <span className="truncate">{mode?.name ?? tp("maps.mixedModes")}</span>
                  </span>
                </div>
              )}
              <div
                className={cn(
                  "grid gap-2",
                  anyMap ? "grid-cols-[repeat(auto-fill,minmax(8.75rem,1fr))]" : "grid-cols-3"
                )}
              >
                {maps.map((map) => (
                  <MapStrip key={map.id} map={map} times={times(map)} />
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </TournamentTeamCardFrame>
  );
}

/**
 * A candidate as a short strip — the picture, the name on a scrim. `times`: how often it was played in this slot,
 * `null` while the round has not been played; a candidate that never came up then steps back.
 */
function MapStrip({ map, times }: Readonly<{ map: CatalogEntityRead; times: number | null }>) {
  const tp = useTranslations("tournamentDetail");
  return (
    <figure
      title={map.name}
      className={cn(
        "relative aspect-[2/1] overflow-hidden rounded-md border border-[color:var(--aqt-border)] bg-[color:var(--aqt-overlay-1)] sm:aspect-[3/1]",
        times === 0 && "opacity-35 saturate-50"
      )}
    >
      {map.image_path ? (
        <Image src={map.image_path} alt="" fill sizes="180px" className="object-cover" />
      ) : (
        <span className="grid h-full place-items-center text-[color:var(--aqt-fg-faint)]">
          <ImageOff aria-hidden width={14} height={14} />
        </span>
      )}
      <span
        aria-hidden
        className="absolute inset-0"
        style={{
          background:
            "linear-gradient(to top, color-mix(in srgb, #000 80%, transparent), transparent 70%)"
        }}
      />
      {times ? (
        <span className="aqt-tnum absolute right-1 top-1 rounded bg-black/65 px-1.5 text-label font-semibold text-[color:var(--aqt-teal)]">
          ×{times}
        </span>
      ) : null}
      <figcaption className="absolute inset-x-0 bottom-0 truncate px-2 pb-1 text-label font-semibold text-white">
        {map.name}
        {times != null ? (
          <span className="sr-only">{tp("maps.playedTimes", { count: times })}</span>
        ) : null}
      </figcaption>
    </figure>
  );
}
