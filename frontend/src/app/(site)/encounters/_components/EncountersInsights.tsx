"use client";

import { useId, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import type { UseQueryResult } from "@tanstack/react-query";

import { useFormatter } from "@/lib/datetime/client";
import { formatPercent } from "@/lib/format";
import { Button } from "@craazzzyyfoxx/admin-kit/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@craazzzyyfoxx/admin-kit/ui/card";
import { StatBand } from "@/components/site/StatBand";
import Image from "@/components/ui/image";
import { PageStateCard } from "@/components/ui/page-state-card";
import { Skeleton } from "@craazzzyyfoxx/admin-kit/ui/skeleton";
import type { DisciplineDescriptor } from "@/types/discipline.types";
import type { EncounterInsights, EncounterStageKind } from "@/types/encounter.types";

import { formatSeriesLength } from "./encounters.helpers";
import { ClosestEncounters } from "./EncountersList";

const STAGE_KIND_LABEL = {
  groups: "encounters.insights.stages.groups",
  playoffs: "encounters.insights.stages.playoffs",
  swiss: "encounters.insights.stages.swiss",
  unassigned: "encounters.insights.stages.unassigned"
} as const satisfies Record<EncounterStageKind, string>;

/** The score lines named one by one; the rare ones after them add up to one row. */
const NAMED_SCORES = 4;

/** A value the data cannot give, written as the table writes one. */
const NONE = "—";

function InsightCard({ title, children }: Readonly<{ title: string; children: ReactNode }>) {
  return (
    <Card asChild>
      <section aria-label={title}>
        <CardHeader className="p-4 pb-3">
          <CardTitle asChild className="text-body">
            <h3>{title}</h3>
          </CardTitle>
        </CardHeader>
        <CardContent className="p-4 pt-0">{children}</CardContent>
      </section>
    </Card>
  );
}

/** A labelled share bar; the visible row is decoration for `summary`, which is what a screen reader hears. */
function ShareRow({
  label,
  value,
  share,
  summary
}: Readonly<{ label: string; value: string; share: number; summary: string }>) {
  return (
    <li className="grid grid-cols-[minmax(3rem,8rem)_minmax(0,1fr)_auto] items-center gap-3 text-caption">
      <span className="sr-only">{summary}</span>
      <span aria-hidden className="truncate text-[color:var(--aqt-fg)]">
        {label}
      </span>
      <span aria-hidden className="h-1.5 overflow-hidden rounded-full bg-[color:var(--aqt-overlay-3)]">
        <span className="block h-full rounded-full bg-[color:var(--aqt-teal)]" style={{ width: `${share * 100}%` }} />
      </span>
      <span aria-hidden className="tabular-nums text-[color:var(--aqt-fg-muted)]">
        {value}
      </span>
    </li>
  );
}

/**
 * «Сводка»: completed encounters under the current filters, all time (the server forces the status). Read only
 * while shown. A histogram bar narrows the list to its closeness bucket and switches to it.
 */
export function EncountersInsights({
  query,
  games,
  filtered,
  onClearFilters,
  onPickCloseness
}: Readonly<{
  query: UseQueryResult<EncounterInsights>;
  /** Installed games by code, passed only when the page spans several. */
  games?: Map<string, DisciplineDescriptor>;
  /** Anything narrows the summary: an empty one then offers to clear the filters. */
  filtered: boolean;
  onClearFilters: () => void;
  onPickCloseness: (start: number, end: number) => void;
}>) {
  const t = useTranslations();
  const format = useFormatter();
  const headingId = useId();
  const data = query.data;

  const body = () => {
    if (query.isError) return <PageStateCard state="error" error={query.error} onAction={() => void query.refetch()} />;
    if (!data) {
      return (
        <div className="space-y-4">
          <Skeleton className="h-28 rounded-xl" />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 3 }, (_, index) => (
              <Skeleton key={index} className="h-56 rounded-xl" />
            ))}
          </div>
        </div>
      );
    }
    if (data.completed === 0) {
      return (
        <PageStateCard state={filtered ? "filtered-empty" : "empty"} onAction={filtered ? onClearFilters : undefined} />
      );
    }

    const pct = (fraction: number) => formatPercent(format, fraction);
    const maxBucket = Math.max(1, ...data.closeness_histogram.map((bucket) => bucket.count));
    const duels = data.score_lines.reduce((sum, line) => sum + line.count, 0);
    // One line past the named ones keeps its own name: "Other" would take the same row.
    const named = data.score_lines.length > NAMED_SCORES + 1 ? NAMED_SCORES : data.score_lines.length;
    const otherScores = data.score_lines.slice(named).reduce((sum, line) => sum + line.count, 0);
    const maxLine = Math.max(1, otherScores, ...data.score_lines.map((line) => line.count));
    const staged = data.stage_kinds.reduce((sum, kind) => sum + kind.count, 0);
    const maxStage = Math.max(1, ...data.stage_kinds.map((kind) => kind.count));

    return (
      <div className="space-y-8">
        <div className="space-y-4">
          <StatBand
            label={t("encounters.insights.title")}
            stats={[
              {
                key: "completed",
                label: t("encounters.insights.completed.label"),
                value: format.number(data.completed),
                note: t("encounters.insights.completed.note")
              },
              {
                key: "length",
                label: t("encounters.insights.length.avg"),
                value: data.avg_series_seconds ? formatSeriesLength(format, data.avg_series_seconds) : NONE,
                note: t("encounters.insights.length.note")
              },
              {
                key: "sweeps",
                label: t("encounters.insights.length.sweepRate"),
                value: data.multi_map ? pct(data.sweeps / data.multi_map) : NONE,
                note: t("encounters.insights.length.sweepsMeta", { sweeps: data.sweeps, distance: data.went_distance })
              },
              {
                key: "closeness",
                label: t("encounters.insights.closeness.title"),
                value: data.avg_closeness == null ? NONE : pct(data.avg_closeness),
                note: t("encounters.insights.closeness.note")
              }
            ]}
          />
          <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
            <InsightCard title={t("encounters.insights.closeness.title")}>
              {/* Every bucket keeps its place: an empty one is a baseline stub (nothing to filter to), so a sparse
              histogram still reads as ten tenths rather than a few floating bars. */}
              <div
                role="group"
                aria-label={t("encounters.insights.closeness.title")}
                className="flex h-36 items-end gap-1"
              >
                {data.closeness_histogram.map((bucket) =>
                  bucket.count === 0 ? (
                    <span key={bucket.start} aria-hidden className="flex h-full min-w-0 flex-1 flex-col justify-end">
                      <span className="h-0.5 rounded-full bg-[color:var(--aqt-border-2)]" />
                    </span>
                  ) : (
                    <Button
                      key={bucket.start}
                      variant="ghost"
                      size="inline"
                      aria-label={t("encounters.insights.closeness.bar", {
                        from: pct(bucket.start),
                        to: pct(bucket.end),
                        count: bucket.count
                      })}
                      className="group h-full min-w-0 flex-1 flex-col items-stretch justify-end gap-0 rounded-sm hover:bg-[color:var(--aqt-overlay-2)]"
                      onClick={() => onPickCloseness(bucket.start, bucket.end)}
                    >
                      <span
                        aria-hidden
                        className="h-4 text-center text-label leading-4 tabular-nums text-[color:var(--aqt-fg-muted)]"
                      >
                        {format.number(bucket.count)}
                      </span>
                      {/* The count's line comes off the top, so the tallest bar still fits under its label. */}
                      <span
                        aria-hidden
                        className="block w-full rounded-t-sm bg-[color:var(--aqt-teal)] opacity-75 transition-opacity group-hover:opacity-100"
                        style={{ height: `calc((100% - 1rem) * ${bucket.count / maxBucket})`, minHeight: 2 }}
                      />
                    </Button>
                  )
                )}
              </div>
              <div
                aria-hidden
                className="mt-1.5 grid grid-cols-3 text-label tabular-nums text-[color:var(--aqt-fg-faint)]"
              >
                <span>{pct(0)}</span>
                <span className="text-center">{pct(0.5)}</span>
                <span className="text-right">{pct(1)}</span>
              </div>
            </InsightCard>

            <InsightCard title={t("encounters.insights.scoreLines.title")}>
              <ul className="space-y-2">
                {data.score_lines.slice(0, named).map((line) => {
                  const score = `${line.winner}:${line.loser}`;
                  return (
                    <ShareRow
                      key={score}
                      label={score}
                      value={format.number(line.count)}
                      share={line.count / maxLine}
                      summary={t("encounters.insights.scoreLines.row", {
                        score,
                        draw: line.winner === line.loser ? "yes" : "no",
                        count: line.count,
                        share: pct(line.count / duels)
                      })}
                    />
                  );
                })}
                {otherScores ? (
                  <ShareRow
                    label={t("encounters.insights.scoreLines.other")}
                    value={format.number(otherScores)}
                    share={otherScores / maxLine}
                    summary={t("encounters.insights.scoreLines.row", {
                      score: t("encounters.insights.scoreLines.other"),
                      draw: "no",
                      count: otherScores,
                      share: pct(otherScores / duels)
                    })}
                  />
                ) : null}
              </ul>
            </InsightCard>

            <InsightCard title={t("encounters.insights.stages.title")}>
              <ul className="space-y-2">
                {data.stage_kinds.map((kind) => (
                  <ShareRow
                    key={kind.kind}
                    label={t(STAGE_KIND_LABEL[kind.kind])}
                    value={format.number(kind.count)}
                    share={kind.count / maxStage}
                    summary={t("encounters.insights.scoreLines.row", {
                      score: t(STAGE_KIND_LABEL[kind.kind]),
                      draw: "no",
                      count: kind.count,
                      share: pct(kind.count / Math.max(1, staged))
                    })}
                  />
                ))}
              </ul>
            </InsightCard>
          </div>
        </div>

        {data.hot_maps.length ? (
          <section aria-label={t("encounters.insights.maps.title")} className="space-y-3">
            <h3 className="font-display text-title font-semibold">{t("encounters.insights.maps.title")}</h3>
            <ul className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6">
              {data.hot_maps.map((map) => (
                <li
                  key={map.name}
                  className="relative isolate flex aspect-video items-end overflow-hidden rounded-xl border border-[color:var(--aqt-border)] bg-[color:var(--aqt-card)] px-3 py-2 text-caption"
                >
                  {map.image_path ? (
                    <Image
                      src={map.image_path}
                      alt=""
                      fill
                      sizes="(max-width: 768px) 50vw, 15rem"
                      className="-z-20 object-cover"
                    />
                  ) : null}
                  <span
                    aria-hidden
                    className="absolute inset-x-0 bottom-0 -z-10 h-2/3 bg-gradient-to-t from-[color:var(--aqt-bg)] to-transparent"
                  />
                  <span className="sr-only">
                    {t("encounters.insights.maps.row", { name: map.name, count: map.count })}
                  </span>
                  <span aria-hidden className="flex w-full items-baseline justify-between gap-2">
                    <span className="truncate font-semibold">{map.name}</span>
                    <span className="aqt-tnum">{format.number(map.count)}</span>
                  </span>
                </li>
              ))}
            </ul>
          </section>
        ) : null}

        {data.closest.length ? (
          <section aria-label={t("encounters.insights.closest.title")} className="space-y-3">
            <h3 className="font-display text-title font-semibold">{t("encounters.insights.closest.title")}</h3>
            <ClosestEncounters rows={data.closest} games={games} />
          </section>
        ) : null}
      </div>
    );
  };

  return (
    <section aria-labelledby={headingId} aria-busy={query.isFetching}>
      <h2 id={headingId} className="sr-only">
        {t("encounters.insights.title")}
      </h2>
      {body()}
    </section>
  );
}
