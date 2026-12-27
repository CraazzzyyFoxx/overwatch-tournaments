"use client";

import { useTranslations } from "next-intl";
import { ChartColumn, List, X } from "lucide-react";

import { useFormatter } from "@/lib/datetime/client";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { FilterChip, FilterChipGroup } from "@craazzzyyfoxx/admin-kit/ui/filter-chip";
import { SearchField } from "@craazzzyyfoxx/admin-kit/ui/search-field";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@craazzzyyfoxx/admin-kit/ui/select";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import type { EncounterOverview } from "@/types/encounter.types";
import type { LookupItem } from "@/types/pagination.types";

import {
  DEFAULT_FILTERS,
  QUICK_FILTERS,
  type EncounterFilterState,
  type EncounterStatus,
  type EncountersView
} from "./encounters.helpers";
import { EncountersFilters, useClosenessLabel } from "./EncountersFilters";
import type { EncountersFilterControls } from "./useEncountersFilters";

const SEGMENTS = [
  { value: "live", label: "encounters.toolbar.status.live" },
  { value: "upcoming", label: "encounters.toolbar.status.upcoming" },
  { value: "completed", label: "encounters.toolbar.status.completed" }
] as const satisfies readonly { value: EncounterStatus; label: string }[];

/** Phones get 40px targets; from `md` the row is the shared 32px toolbar height. */
const TOUCH = "max-md:h-10";
/**
 * A phone's row that scrolls sideways instead of wrapping, out to the screen's edge, so a control it cuts reads as
 * "more". The padding is the focus ring's: a scroller clips what it cannot hold.
 */
const STRIP =
  "scroll-more min-w-0 [scrollbar-width:none] max-md:-mx-4 max-md:-my-1 max-md:overflow-x-auto max-md:px-4 max-md:py-1 [&::-webkit-scrollbar]:hidden";

/**
 * The one toolbar row, the tournament list's: status chips with the filtered overview's counts, the search,
 * «Фильтры», the order and the list/summary switch. Sticky under the site header from `md` up; on a phone it would
 * eat too much of the viewport, and there it folds into three rows.
 */
export function EncountersToolbar({
  controls,
  counts,
  tournaments,
  gameBound
}: Readonly<{
  controls: EncountersFilterControls;
  /** The overview under the current filters; `undefined` while it loads. */
  counts: EncounterOverview["counts"] | undefined;
  tournaments: LookupItem[];
  /** The page reads one game: its game-bound filters are offered. */
  gameBound: boolean;
}>) {
  const t = useTranslations();
  const format = useFormatter();
  const { filters, patchFilters } = controls;
  const upcoming = filters.status === "upcoming";

  return (
    <div
      data-pinned=""
      className="z-30 -mx-4 bg-[color:var(--aqt-bg)]/95 px-4 py-2 backdrop-blur md:sticky md:top-[var(--aqt-header-h)] md:-mx-6 md:px-6 xl:-mx-10 xl:px-10"
    >
      <section
        aria-label={t("encounters.toolbar.label")}
        className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-center"
      >
        <div className={STRIP}>
          <FilterChipGroup label={t("common.status")} className="w-max flex-nowrap">
            <FilterChip
              active={filters.status === null}
              count={counts ? format.number(counts.all) : undefined}
              onClick={() => patchFilters({ status: null })}
              className={TOUCH}
            >
              {t("encounters.toolbar.status.all")}
            </FilterChip>
            {SEGMENTS.map((segment) => {
              const count = counts?.[segment.value];
              // An empty status narrows to nothing, one that holds everything is "All" again. The chosen one stays:
              // it could not be read or undone otherwise.
              if (filters.status !== segment.value && (count === 0 || (count != null && count === counts?.all))) {
                return null;
              }
              return (
                <FilterChip
                  key={segment.value}
                  active={filters.status === segment.value}
                  count={count == null ? undefined : format.number(count)}
                  dotColor={segment.value === "live" ? "var(--aqt-status-live)" : undefined}
                  onClick={() => patchFilters({ status: segment.value })}
                  className={TOUCH}
                >
                  {t(segment.label)}
                </FilterChip>
              );
            })}
          </FilterChipGroup>
        </div>

        <SearchField
          value={controls.searchValue}
          onValueChange={controls.setSearchValue}
          label={t("encounters.toolbar.searchLabel")}
          placeholder={t("encounters.toolbar.searchPlaceholder")}
          containerClassName="md:ml-auto md:w-[240px]"
          className={TOUCH}
        />

        <div className="flex items-center gap-2">
          <EncountersFilters
            controls={controls}
            counts={counts}
            tournaments={tournaments}
            gameBound={gameBound}
            triggerClassName={TOUCH}
          />
          {/* «Предстоят» always reads soonest first: the select says so instead of offering an order it ignores. */}
          <Select
            value={upcoming ? "soonest" : filters.sort}
            disabled={upcoming}
            onValueChange={(value) => patchFilters({ sort: value as EncounterFilterState["sort"] })}
          >
            <SelectTrigger
              aria-label={t("common.sortBy")}
              size="sm"
              className={`min-w-0 max-md:flex-1 md:w-auto ${TOUCH}`}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {upcoming ? (
                <SelectItem value="soonest">{t("encounters.toolbar.sort.soonest")}</SelectItem>
              ) : (
                <>
                  <SelectItem value="date">{t("encounters.toolbar.sort.date")}</SelectItem>
                  <SelectItem value="closeness">{t("encounters.toolbar.sort.closeness")}</SelectItem>
                </>
              )}
            </SelectContent>
          </Select>
          <ToggleGroup
            variant="pill"
            size="sm"
            value={controls.view}
            onValueChange={(value) => controls.setView(value as EncountersView)}
            aria-label={t("encounters.toolbar.view.label")}
            className="shrink-0"
          >
            <ToggleGroupItem value="list" className={TOUCH}>
              <List aria-hidden width={14} height={14} />
              <span className="sr-only">{t("encounters.toolbar.view.list")}</span>
            </ToggleGroupItem>
            <ToggleGroupItem value="insights" className={TOUCH}>
              <ChartColumn aria-hidden width={14} height={14} />
              <span className="sr-only">{t("encounters.toolbar.view.insights")}</span>
            </ToggleGroupItem>
          </ToggleGroup>
        </div>
      </section>
    </div>
  );
}

/**
 * One removable chip per filter in effect (status aside: the segments show it) and «Сбросить», which keeps the
 * status and the order. Nothing renders while nothing narrows.
 */
export function EncountersActiveFilters({
  controls,
  tournaments
}: Readonly<{ controls: EncountersFilterControls; tournaments: LookupItem[] }>) {
  const t = useTranslations();
  const closenessLabel = useClosenessLabel();
  // What the reads use: the settled term, and under every game no tournament/stage.
  const active = controls.effectiveFilters;
  const clear = (patch: Partial<EncounterFilterState>) =>
    controls.applyFilters({ ...controls.filters, query: active.query, ...patch });
  const chips: { key: string; label: string; patch: Partial<EncounterFilterState> }[] = [];

  if (active.tournament_id != null) {
    const name = tournaments.find((item) => item.id === active.tournament_id)?.name ?? `#${active.tournament_id}`;
    chips.push({
      key: "tournament",
      label: t("encounters.chips.tournament", { name }),
      patch: { tournament_id: null }
    });
  }
  if (active.stage_id != null || active.stage_item_id != null) {
    chips.push({ key: "stage", label: t("encounters.chips.stage"), patch: { stage_id: null, stage_item_id: null } });
  }
  if (active.best_of != null) {
    chips.push({
      key: "best_of",
      label: t("encounters.toolbar.formatValue", { count: active.best_of }),
      patch: { best_of: null }
    });
  }
  if (active.closeness_min != null || active.closeness_max != null) {
    chips.push({
      key: "closeness",
      label: closenessLabel(active.closeness_min, active.closeness_max),
      patch: { closeness_min: null, closeness_max: null }
    });
  }
  if (active.query) {
    chips.push({ key: "query", label: t("encounters.chips.search", { query: active.query }), patch: { query: "" } });
  }
  for (const quick of QUICK_FILTERS) {
    if (quick.isOn(active)) chips.push({ key: quick.id, label: t(quick.label), patch: quick.patch(false) });
  }
  if (!chips.length) return null;

  return (
    <div role="group" aria-label={t("encounters.chips.label")} className="flex flex-wrap items-center gap-2">
      {chips.map((chip) => (
        <Button
          key={chip.key}
          variant="accent"
          size="sm"
          className={`gap-1.5 ${TOUCH}`}
          aria-label={t("encounters.chips.remove", { label: chip.label })}
          onClick={() => clear(chip.patch)}
        >
          {chip.label}
          <X aria-hidden />
        </Button>
      ))}
      <Button
        variant="ghost"
        size="sm"
        className={TOUCH}
        onClick={() => controls.applyFilters({ ...DEFAULT_FILTERS, status: active.status, sort: active.sort })}
      >
        {t("common.reset")}
      </Button>
    </div>
  );
}
