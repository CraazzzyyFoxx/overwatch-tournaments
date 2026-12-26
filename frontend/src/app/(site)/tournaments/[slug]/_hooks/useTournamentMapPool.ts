"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

import { useBracketRoundLabel } from "@/hooks/useBracketRoundLabel";
import { UNKNOWN_ROUND_SHAPE } from "@/lib/bracket/round-name";
import pickBanService from "@/services/pickBan.service";
import tournamentService from "@/services/tournament.service";
import { mapPoolConfigsQueryOptions } from "@/lib/tournament/map-pool-query";
import type { CatalogEntityRead } from "@/types/catalog.types";
import type { PickBanConfig } from "@/types/tournament.types";
import { useCatalogEntities } from "@/hooks/useCatalogEntities";

type MapPoolGroup = {
  /** Game mode name (Control, Hybrid…); "—" when the catalogue names none. */
  gamemode: string;
  maps: CatalogEntityRead[];
};

type MapPoolView = {
  byGamemode: MapPoolGroup[];
  total: number;
};

/** One slot of a slot-mode config: the candidates for map N of the series. */
type MapPoolSlotView = {
  position: number;
  maps: CatalogEntityRead[];
};

/**
 * One scope a veto config is saved at: the tournament, a stage, or — the case
 * organizers actually author — a single round of a stage.
 */
export type MapPoolScopeView = {
  /** `stage:<id>` / `round:<stageId>:<round>`, the admin scope vocabulary. */
  key: string;
  stageId: number;
  stageName: string;
  /** "Round 2" / "LB Round 1"; `null` for a config that covers the whole stage. */
  round: string | null;
  /** The scope in one line — "Playoff · LB Round 1" — for labels and titles. */
  title: string;
  pool: MapPoolView;
  /**
   * Slot mode picks one map per series slot from its own candidate list, so a
   * round's pool is a list of lists, not one bag of maps. `null` for a flat
   * pool-mode config, where every map is a candidate for every map of the series.
   */
  slots: MapPoolSlotView[] | null;
};

/** The tournament-wide config beside narrower ones: what every round without its own pool plays from. */
export type MapPoolRest = Pick<MapPoolScopeView, "key" | "pool" | "slots">;

/** A stage's own pool: the union of its rounds, and those rounds in play order. */
export type MapPoolStageView = {
  stageId: number;
  stageName: string;
  pool: MapPoolView;
  rounds: MapPoolScopeView[];
};

export type TournamentMapPool = {
  /** Every map any veto config of the tournament names, grouped by game mode. */
  pool: MapPoolView;
  /**
   * The pools the organizer actually authored, grouped by stage and in play
   * order within it. Empty when a single tournament-wide config decides
   * everything and `pool` is already the whole story.
   */
  stages: MapPoolStageView[];
  /**
   * `null` while `stages` is empty (then `pool` is it), when no tournament-wide config names a map, or when every
   * stage has a pool of its own for its other rounds.
   */
  rest: MapPoolRest | null;
  isPending: boolean;
  isError: boolean;
  /** Why each failed read behind the pool failed, for the card that reports it. */
  error: (Error | null)[];
  isFetching: boolean;
  refetch: () => void;
};

const mapPoolQueryKeys = {
  configs: (tournamentId: number) =>
    ["public", "tournament", tournamentId, "pick-ban-configs"] as const,
  stages: (tournamentId: number) => ["public", "tournament", tournamentId, "stages"] as const
};

/** Every map id the given veto configs name, anywhere: pool, slots, reserves. */
function collectPoolIds(configs: PickBanConfig[]): Set<number> {
  const ids = new Set<number>();
  for (const config of configs) {
    for (const id of config.item_ids) ids.add(id);
    for (const slot of config.slots) {
      for (const id of slot.candidates) ids.add(id);
      if (slot.reserve_item_id != null) ids.add(slot.reserve_item_id);
    }
  }
  return ids;
}

/**
 * Whether any map veto config names a map — the Maps tab's present-or-absent
 * gate. Seeded by the layout's overview boundary.
 */
export function useTournamentHasMapPool(tournamentId: number | undefined): boolean {
  const { data } = useQuery({
    ...mapPoolConfigsQueryOptions(tournamentId ?? -1),
    enabled: tournamentId !== undefined
  });
  return collectPoolIds((data?.configs ?? []).filter((config) => config.kind === "map")).size > 0;
}

function groupByGamemode(maps: CatalogEntityRead[]): MapPoolView {
  const buckets = new Map<string, CatalogEntityRead[]>();
  for (const map of maps) {
    const key = map.parent?.name ?? "—";
    const bucket = buckets.get(key);
    if (bucket) bucket.push(map);
    else buckets.set(key, [map]);
  }
  const byGamemode = [...buckets.entries()]
    .map(([gamemode, list]) => ({
      gamemode,
      maps: [...list].sort((a, b) => a.name.localeCompare(b.name))
    }))
    .sort((a, b) => a.gamemode.localeCompare(b.gamemode));
  return { byGamemode, total: maps.length };
}

/**
 * Sort weight of a round inside its stage: the stage-wide pool first, then the
 * upper bracket climbing (1, 2, 3…), then the lower bracket (-1, -2…) — the
 * order the bracket itself reads in.
 */
function roundOrder(round: number | null): number {
  if (round == null) return 0;
  return round > 0 ? round : 500 - round;
}

/**
 * The tournament's map pool, derived from its pick-ban configs.
 *
 * There is no "map pool" entity: the pool is whatever the veto configuration
 * can produce. `pool` is the union across every config — the whole tournament's
 * map list. `scopes` keeps the shape the organizer authored: pools are usually
 * saved per ROUND (a Bo3 round names three slot pools of its own), and merging
 * those into one bag hides which maps a given round can actually play.
 */
export function useTournamentMapPool(tournamentId: number, discipline: string): TournamentMapPool {
  const roundLabel = useBracketRoundLabel();
  const tBracket = useTranslations("bracket");
  // No `.catch(() => ({ configs: [] }))` here: a failed read must stay
  // distinguishable from "the organizer configured nothing".
  const configsQuery = useQuery({
    queryKey: mapPoolQueryKeys.configs(tournamentId),
    queryFn: () => pickBanService.listPublicConfigs(tournamentId)
  });
  // The tournament's own game's maps; each carries its mode as `parent`, which the pool is grouped by.
  const mapsQuery = useCatalogEntities(discipline, "map");
  const stagesQuery = useQuery({
    queryKey: mapPoolQueryKeys.stages(tournamentId),
    queryFn: () => tournamentService.getStages(tournamentId)
  });

  const derived = useMemo(() => {
    const configs = (configsQuery.data?.configs ?? []).filter((config) => config.kind === "map");
    const maps = (mapsQuery.data ?? []).filter((map) => map.attrs.in_competitive !== false);
    const mapsById = new Map(maps.map((map) => [map.id, map]));
    const resolve = (ids: Iterable<number>) =>
      [...ids].map((id) => mapsById.get(id)).filter((map): map is CatalogEntityRead => map !== undefined);

    const pool = groupByGamemode(resolve(collectPoolIds(configs)));
    const slotsOf = (config: PickBanConfig): MapPoolSlotView[] | null =>
      config.slots.length === 0
        ? null
        : [...config.slots]
            .sort((left, right) => left.position - right.position)
            .map((slot) => ({
              position: slot.position,
              maps: resolve(
                new Set(
                  slot.reserve_item_id == null
                    ? slot.candidates
                    : [...slot.candidates, slot.reserve_item_id]
                )
              )
            }));

    const stagesById = new Map((stagesQuery.data ?? []).map((stage) => [stage.id, stage] as const));
    const scopes: MapPoolScopeView[] = configs
      .filter((config) => config.stage_id != null)
      .map((config) => {
        const stageId = config.stage_id as number;
        const stage = stagesById.get(stageId);
        const stageName = stage?.name ?? `#${stageId}`;
        // No encounters are read here, so the stage's shape is unknown: a round
        // keeps its plain depth rather than being guessed into a final.
        const round =
          config.round == null
            ? null
            : config.third_place
              ? tBracket("thirdPlace")
              : roundLabel(config.round, UNKNOWN_ROUND_SHAPE);
        return {
          key:
            config.round == null
              ? `stage:${stageId}`
              : `${config.third_place ? "third" : "round"}:${stageId}:${config.round}`,
          stageId,
          stageName,
          round,
          title: round == null ? stageName : `${stageName} · ${round}`,
          pool: groupByGamemode(resolve(collectPoolIds([config]))),
          slots: slotsOf(config),
          // The third-place match reads right after the round it shares.
          order: (stage?.order ?? stageId) * 1000 + roundOrder(config.round) + (config.third_place ? 0.5 : 0)
        };
      })
      // Rules that name no maps leave their matches to the wider pool.
      .filter((scope) => scope.pool.total > 0)
      .sort((left, right) => left.order - right.order);

    // Consecutive runs are one stage, since the sort put them in play order.
    // A stage's pool is the union of its rounds — what "this stage can play".
    const stages: MapPoolStageView[] = [];
    for (const scope of scopes) {
      const last = stages.at(-1);
      if (last?.stageId === scope.stageId) last.rounds.push(scope);
      else
        stages.push({
          stageId: scope.stageId,
          stageName: scope.stageName,
          pool: { byGamemode: [], total: 0 },
          rounds: [scope]
        });
    }
    for (const stage of stages) {
      const ids = new Set<number>();
      for (const round of stage.rounds) {
        for (const group of round.pool.byGamemode) for (const map of group.maps) ids.add(map.id);
      }
      stage.pool = groupByGamemode(resolve(ids));
    }

    const base = configs.find((config) => config.stage_id == null);
    const basePool = base && groupByGamemode(resolve(collectPoolIds([base])));
    const stageWide = new Set(scopes.filter((scope) => scope.round === null).map((scope) => scope.stageId));
    const isPlayed = stagesQuery.data?.some((stage) => !stageWide.has(stage.id)) ?? true;
    const rest: MapPoolRest | null =
      base && basePool && basePool.total > 0 && stages.length > 0 && isPlayed
        ? { key: "tournament", pool: basePool, slots: slotsOf(base) }
        : null;

    return { pool, stages, rest };
  }, [configsQuery.data, mapsQuery.data, stagesQuery.data, roundLabel, tBracket]);

  return {
    ...derived,
    isPending: configsQuery.isPending || mapsQuery.isPending,
    isError: configsQuery.isError || mapsQuery.isError,
    error: [configsQuery.error, mapsQuery.error],
    isFetching: configsQuery.isFetching || mapsQuery.isFetching,
    refetch: () => {
      void configsQuery.refetch();
      void mapsQuery.refetch();
    }
  };
}
